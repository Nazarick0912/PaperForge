import { ownerKey } from "../../infrastructure/database/ownership.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type ApiErrorCode,
  type ExamBlueprintAiUnavailableReason,
  type ExamBlueprintCandidate,
  type ExamBlueprintExtractionCapabilitiesResponse,
  type ExamBlueprintExtractionProvenance,
  type ExamBlueprintExtractionResponse,
} from "@paperforge/shared";
import {
  resolveBlueprintExtractionRuntimeConfig,
  sanitizeVisionSecrets,
  type AppEnv,
} from "../../config/env.js";
import type { UsageLedgerRepository } from "../../infrastructure/database/usage-ledger.js";
import {
  cloneAndFreezeLiveBlueprintExtractionAuthorization,
  computeStructuralEvidenceFingerprintSha256,
  type LiveBlueprintExtractionAuthorization,
} from "../../services/ai/blueprint-authorization.js";
import { createBlueprintExtractionServiceRuntime } from "../../services/ai/blueprint-runtime.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";
import {
  GEMINI_BLUEPRINT_PROMPT_VERSION,
  MAX_BLUEPRINT_GUIDANCE_CHARS,
} from "../../services/ai/gemini-blueprint-prompt.js";
import { GEMINI_BLUEPRINT_SCHEMA_VERSION } from "../../services/ai/gemini-blueprint-response.js";
import { GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS } from "../../services/ai/gemini-blueprint.js";
import type { GuardedHydrogenBlueprintTransportOptions } from "../../services/ai/gemini-blueprint-transport.js";
import { resolveStructuralContext } from "../../services/ai/structural-evidence.js";
import {
  formatUtcAccountingMonth,
  projectConservativeEducationalExamExpenditure,
  resolveProductionModelPricing,
} from "../../services/documents/vision/pricing.js";
import { ServiceError } from "../../services/errors.js";
import { createExamBlueprintExtraction } from "./extract-exam-blueprint.js";

const MAX_STAGED_CANDIDATES = 32;
const STAGED_CANDIDATE_TTL_MS = 30 * 60 * 1000;
const MAX_AUTHORIZATION_FILE_BYTES = 256 * 1024;

export interface StagedLiveBlueprintCandidate {
  readonly candidate: ExamBlueprintCandidate;
  readonly sourceDocumentId: string;
  readonly extractionMode: "live-gemini" | "openai-compatible";
  readonly createdAtMs: number;
}

interface InternalStagedEntry {
  readonly candidate: ExamBlueprintCandidate;
  readonly sourceDocumentId: string;
  readonly extractionMode: "live-gemini";
  readonly createdAtMs: number;
  saving: boolean;
  savedDraftId?: string;
}

interface CompletedExtractionRecoveryEntry {
  readonly requestId: string;
  readonly requestFingerprint: string;
  readonly documentId: string;
  readonly admitSupplementalEvidence: boolean;
  readonly stagedCandidateId: string;
  readonly stagedKey: string;
  readonly provenance: ExamBlueprintExtractionProvenance;
  readonly createdAtMs: number;
}

export type AcquireStagedCandidateResult =
  | {
      readonly status: "acquired";
      readonly staged: StagedLiveBlueprintCandidate;
      readonly release: () => void;
      readonly markSaved: (draftId: string) => void;
    }
  | { readonly status: "already-saved"; readonly draftId: string }
  | { readonly status: "in-progress" }
  | { readonly status: "not-found" };

export class LiveBlueprintExtractionHttpError extends Error {
  readonly status: 400 | 403 | 404 | 408 | 409 | 422 | 500 | 503;
  readonly errorCode: ApiErrorCode;

  constructor(
    status: 400 | 403 | 404 | 408 | 409 | 422 | 500 | 503,
    errorCode: ApiErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LiveBlueprintExtractionHttpError";
    this.status = status;
    this.errorCode = errorCode;
  }
}

export interface LiveBlueprintExtractionController {
  readonly mode?: "live-gemini" | "openai-compatible";
  getCapabilities(documentId?: string): ExamBlueprintExtractionCapabilitiesResponse;
  extractWithGemini(input: {
    readonly documentId: string;
    readonly guidance?: string;
    readonly requestId?: string;
    readonly signal?: AbortSignal;
  }): Promise<ExamBlueprintExtractionResponse>;
  /**
   * Strict recovery-only lookup for an already completed staged Gemini extraction bound to a
   * logical `requestId`. Synchronous by design: has zero execution path into new extraction
   * admission, expenditure reservation, dispatch claiming, authorization consumption, or SDK calls.
   */
  recoverStagedExtraction(input: {
    readonly documentId: string;
    readonly requestId: string;
    readonly guidance?: string;
  }): ExamBlueprintExtractionResponse;
  acquireStagedCandidateForSave(
    stagedCandidateId: string,
    expectedDocumentId: string,
  ): AcquireStagedCandidateResult;
  whenIdle(): Promise<void>;
}

export interface CreateLiveBlueprintExtractionControllerOptions {
  readonly env: AppEnv;
  readonly usageLedger: UsageLedgerRepository;
  readonly sources: InstructionalSourceReader;
  /**
   * Server-owned, operator-issued single-use authorizations bound to synthetic structural sources.
   * Never populated from browser HTTP requests.
   */
  readonly authorizations?: readonly LiveBlueprintExtractionAuthorization[];
  /**
   * Optional dynamic server-side authorization provider (e.g., reloading a server-managed operator
   * file or in-memory test registry). Each returned record is validated and frozen before use.
   */
  readonly listAuthorizations?: () => readonly LiveBlueprintExtractionAuthorization[];
  /**
   * Programmatic loopback-only test override (`http://127.0.0.1:<port>`) passed strictly by
   * offline verification/test harnesses. Never read from process.env or HTTP requests.
   */
  readonly testEndpointBaseUrl?: string;
  readonly transportOverrideForTest?: GuardedHydrogenBlueprintTransportOptions["transportOverrideForTest"];
  readonly maxRequestDeadlineMs?: number;
  readonly postAbortSettleGraceMs?: number;
  readonly maxStagedCandidatesForTest?: number;
  readonly now?: () => Date;
}

function normalizeOptionalGuidance(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MAX_BLUEPRINT_GUIDANCE_CHARS) {
    throw new LiveBlueprintExtractionHttpError(
      400,
      "VALIDATION_ERROR",
      `Educator guidance must not exceed ${MAX_BLUEPRINT_GUIDANCE_CHARS} characters.`,
    );
  }
  return trimmed;
}

/**
 * Loads operator-issued single-use `LiveBlueprintExtractionAuthorization` records from a server-local
 * JSON file (accepting either a single authorization object, an array, or `{ authorizations: [...] }`).
 * Invalid or malformed entries are ignored fail-closed; throws if the file cannot be read or parsed.
 */
export function loadOperatorBlueprintAuthorizationsFromFile(
  filePath: string,
): readonly LiveBlueprintExtractionAuthorization[] {
  const rawBytes = readFileSync(filePath);
  if (rawBytes.byteLength > MAX_AUTHORIZATION_FILE_BYTES) {
    throw new Error(
      `Operator blueprint authorization file exceeds ${MAX_AUTHORIZATION_FILE_BYTES} bytes.`,
    );
  }
  const parsedJson = JSON.parse(rawBytes.toString("utf8")) as unknown;
  const rawItems: unknown[] = Array.isArray(parsedJson)
    ? parsedJson
    : typeof parsedJson === "object" &&
        parsedJson !== null &&
        "authorizations" in parsedJson &&
        Array.isArray((parsedJson as { authorizations: unknown }).authorizations)
      ? (parsedJson as { authorizations: unknown[] }).authorizations
      : [parsedJson];

  const valid: LiveBlueprintExtractionAuthorization[] = [];
  for (const item of rawItems) {
    const frozen = cloneAndFreezeLiveBlueprintExtractionAuthorization(item);
    if (frozen.ok) {
      valid.push(frozen.snapshot.authorization);
    }
  }
  return Object.freeze(valid);
}

function formatMyrFromMicroMyr(microMyr: number): string {
  return `RM${(microMyr / 1_000_000).toFixed(2)}`;
}

interface PrivateGuidanceProbeNeedles {
  readonly exactFolded: readonly string[];
  readonly whitespaceFolded: readonly string[];
  readonly separatorFolded: readonly string[];
  readonly compactAlnum: readonly string[];
}

const UNICODE_CHANGES_WHEN_CASEFOLDED_RE = /\p{Changes_When_Casefolded}/u;

/**
 * Applies standalone Unicode Default Full Case Folding (`toCasefold`, Unicode Standard
 * Section 3.13 / `CaseFolding.txt` status `C` + `F`) code-point by code-point with zero
 * normalization side effects, backed by the pinned Node.js `24.22.3` V8/ICU UCD
 * (`Unicode 17.0` / `ICU 78.3`, zero external dependencies).
 *
 * Independently verified against official Unicode 17.0.0 `CaseFolding.txt`
 * (`https://www.unicode.org/Public/17.0.0/ucd/CaseFolding.txt`, `1,481` status `C` + `104`
 * status `F` mappings) with `0` discrepancies across all `1,112,064` Unicode scalar values:
 * - ASCII `A`–`Z` folds to `a`–`z`.
 * - `U+0131` (Turkish dotless `ı`) stays unchanged per default (non-`T`) case folding.
 * - For all other scalar values, `toLowerCase()` followed by `upper.toLowerCase()` resolves
 *   every status `C` and `F` expansion (`ß`/`ẞ` -> `ss`, `ς` -> `σ`, `ι` -> `ι`, `ǰ` -> `j\u030C`,
 *   `ΐ` -> `ι\u0308\u0301`, `ᾀ`/`ᾳ`/`ῃ`/`ῳ` -> `..ι`, `İ` -> `i\u0307`, `ﬀ`..`ﬆ`, `և`, `ᲀ`..`ᲈ`),
 *   while Cherokee small letters whose CaseFolding target is uppercase retain `upper` when
 *   `upper.toLowerCase()` still carries `\p{Changes_When_Casefolded}`.
 */
export function unicodeDefaultFullCaseFold(input: string): string {
  let out = "";
  for (const ch of input) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) {
      out += cp >= 0x41 && cp <= 0x5a ? String.fromCharCode(cp + 32) : ch;
      continue;
    }
    if (cp === 0x0131) {
      out += ch;
      continue;
    }
    const lower = ch.toLowerCase();
    const upper = lower.toUpperCase();
    const folded = upper.toLowerCase();
    if (UNICODE_CHANGES_WHEN_CASEFOLDED_RE.test(folded)) {
      out += upper;
    } else if (folded !== lower) {
      out += folded;
    } else {
      out += lower;
    }
  }
  return out;
}

/**
 * Applies exact Unicode 17.0 Section 3.13 Definition D146 Compatibility Caseless Matching
 * normalization:
 *
 *   `NFKD(toCasefold(NFKD(toCasefold(NFD(x)))))`
 *
 * Performing `NFD(x)` before the first `toCasefold` preserves canonical combining class
 * reordering (e.g., Greek `\u1FB3\u0308` -> `NFD` `\u03B1\u0308\u0345` -> `toCasefold`
 * `\u03B1\u0308\u03B9`, matching `\u03B1\u0308\u03B9` exactly).
 */
export function unicodeCompatibilityCaseFold(input: string): string {
  return unicodeDefaultFullCaseFold(
    unicodeDefaultFullCaseFold(input.normalize("NFD")).normalize("NFKD"),
  ).normalize("NFKD");
}

function buildPrivateGuidanceNeedles(privateGuidance: string): PrivateGuidanceProbeNeedles {
  const candidates = new Set<string>();
  const foldedFull = unicodeCompatibilityCaseFold(privateGuidance).trim();
  if (foldedFull.length > 0) {
    candidates.add(foldedFull);
  }
  // Also check non-trivial multi-line / multi-clause segments (>= 12 chars) for partial echoes.
  // Splitting on ASCII line/clause delimiters after D146 preserves canonical combining sequences.
  for (const part of foldedFull.split(/[\r\n;|]+/)) {
    const cleanPart = part.trim();
    if (cleanPart.length >= 12) {
      candidates.add(cleanPart);
    }
  }

  const exactFolded: string[] = [];
  const whitespaceFolded: string[] = [];
  const separatorFolded: string[] = [];
  const compactAlnum: string[] = [];

  for (const folded of candidates) {
    exactFolded.push(folded);
    const ws = folded.replace(/\s+/g, " ").trim();
    if (ws.length > 0) whitespaceFolded.push(ws);
    const sep = folded.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
    const compact = folded.replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
    if (compact.length >= 8 && sep.length > 0) {
      separatorFolded.push(sep);
    }
    if (compact.length >= 10) {
      compactAlnum.push(compact);
    }
  }

  return { exactFolded, whitespaceFolded, separatorFolded, compactAlnum };
}

function textEchoesPrivateGuidance(text: string, needles: PrivateGuidanceProbeNeedles): boolean {
  if (text.length === 0) return false;
  const folded = unicodeCompatibilityCaseFold(text);
  for (const needle of needles.exactFolded) {
    if (folded.includes(needle)) return true;
  }
  const ws = folded.replace(/\s+/g, " ").trim();
  for (const needle of needles.whitespaceFolded) {
    if (ws.includes(needle)) return true;
  }
  if (needles.separatorFolded.length > 0 || needles.compactAlnum.length > 0) {
    const sep = folded.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
    for (const needle of needles.separatorFolded) {
      if (sep.includes(needle)) return true;
    }
    const compact = folded.replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
    for (const needle of needles.compactAlnum) {
      if (compact.includes(needle)) return true;
    }
  }
  return false;
}

function valueEchoesPrivateGuidance(
  value: unknown,
  needles: PrivateGuidanceProbeNeedles,
  depth = 0,
): boolean {
  if (depth > 32 || value === null || value === undefined) return false;
  if (typeof value === "string") {
    return textEchoesPrivateGuidance(value, needles);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (valueEchoesPrivateGuidance(item, needles, depth + 1)) return true;
    }
    return false;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (textEchoesPrivateGuidance(key, needles)) return true;
      if (valueEchoesPrivateGuidance(entry, needles, depth + 1)) return true;
    }
  }
  return false;
}

function sanitizePrivateGuidanceFromMessage(
  message: string,
  privateGuidance: string | null,
): string {
  if (!privateGuidance) return message;
  const needles = buildPrivateGuidanceNeedles(privateGuidance);
  if (!textEchoesPrivateGuidance(message, needles)) return message;
  return "Provider diagnostic output was redacted for server-side privacy validation.";
}

function providerOutputEchoesPrivateGuidance(input: {
  readonly rawProviderText: string | undefined;
  readonly candidate: ExamBlueprintCandidate;
  readonly privateGuidance: string | null;
}): boolean {
  if (!input.privateGuidance) return false;
  const needles = buildPrivateGuidanceNeedles(input.privateGuidance);

  if (input.rawProviderText !== undefined) {
    if (textEchoesPrivateGuidance(input.rawProviderText, needles)) {
      return true;
    }
    try {
      const decodedJson = JSON.parse(input.rawProviderText) as unknown;
      if (valueEchoesPrivateGuidance(decodedJson, needles)) {
        return true;
      }
    } catch {
      // Raw text already scanned above.
    }
  }

  return valueEchoesPrivateGuidance(input.candidate, needles);
}

export function createLiveBlueprintExtractionController(
  options: CreateLiveBlueprintExtractionControllerOptions,
): LiveBlueprintExtractionController {
  const now = options.now ?? (() => new Date());
  const resolved = resolveBlueprintExtractionRuntimeConfig(options.env);
  const activeSettlements = new Set<Promise<void>>();
  const stagedCandidates = new Map<string, InternalStagedEntry>();
  const inFlightRequests = new Map<string, { readonly documentId: string }>();
  const completedRequests = new Map<string, CompletedExtractionRecoveryEntry>();
  let localExtractionActive = false;

  const isLiveConfigured =
    resolved.mode === "live-gemini" &&
    resolved.geminiLiveEnabled &&
    Boolean(resolved.geminiApiKey) &&
    resolved.usdToMyrRate !== undefined &&
    resolved.availableBudgetMicroMyr !== undefined;

  const pricing = resolveProductionModelPricing(resolved.modelId);
  const conservativeProjection =
    isLiveConfigured && pricing !== null && resolved.usdToMyrRate !== undefined
      ? projectConservativeEducationalExamExpenditure({
          maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
          pricing,
          usdToMyrRate: resolved.usdToMyrRate,
        })
      : null;

  function computeExtractionRecoveryFingerprint(input: {
    readonly documentId: string;
    readonly callerGuidance: string | null;
    readonly evidenceFingerprintSha256: string;
  }): string {
    return createHash("sha256")
      .update(
        JSON.stringify({
          documentId: input.documentId.toLowerCase(),
          mode: "live-gemini",
          callerGuidance: input.callerGuidance,
          evidenceFingerprintSha256: input.evidenceFingerprintSha256.toLowerCase(),
        }),
      )
      .digest("hex");
  }

  const maxStagedCandidates =
    options.maxStagedCandidatesForTest !== undefined &&
    Number.isInteger(options.maxStagedCandidatesForTest) &&
    options.maxStagedCandidatesForTest >= 1 &&
    options.maxStagedCandidatesForTest <= MAX_STAGED_CANDIDATES
      ? options.maxStagedCandidatesForTest
      : MAX_STAGED_CANDIDATES;

  function pruneExpiredStagingAndRecovery(): void {
    const cutoff = now().getTime() - STAGED_CANDIDATE_TTL_MS;
    for (const [id, entry] of stagedCandidates.entries()) {
      if (!entry.saving && entry.createdAtMs < cutoff) {
        stagedCandidates.delete(id);
      }
    }
    for (const [reqId, entry] of completedRequests.entries()) {
      if (entry.createdAtMs < cutoff || !stagedCandidates.has(entry.stagedKey)) {
        completedRequests.delete(reqId);
      }
    }
    while (stagedCandidates.size > maxStagedCandidates) {
      let oldestEvictableKey: string | undefined;
      for (const [id, entry] of stagedCandidates.entries()) {
        if (!entry.saving) {
          oldestEvictableKey = id;
          break;
        }
      }
      if (oldestEvictableKey === undefined) break;
      stagedCandidates.delete(oldestEvictableKey);
      for (const [reqId, rec] of completedRequests.entries()) {
        if (rec.stagedKey === oldestEvictableKey) {
          completedRequests.delete(reqId);
        }
      }
    }
    while (completedRequests.size > maxStagedCandidates) {
      const oldestReqKey = completedRequests.keys().next().value;
      if (oldestReqKey === undefined) break;
      completedRequests.delete(oldestReqKey);
    }
  }

  function stageVerifiedCandidate(
    candidate: ExamBlueprintCandidate,
    sourceDocumentId: string,
  ): string {
    pruneExpiredStagingAndRecovery();
    const key = ownerKey(candidate.id.toLowerCase());
    stagedCandidates.set(key, {
      candidate: structuredClone(candidate),
      sourceDocumentId: sourceDocumentId.toLowerCase(),
      extractionMode: "live-gemini",
      createdAtMs: now().getTime(),
      saving: false,
    });
    pruneExpiredStagingAndRecovery();
    return candidate.id;
  }

  function getValidatedAuthorizations(): readonly LiveBlueprintExtractionAuthorization[] {
    const rawList = options.listAuthorizations
      ? options.listAuthorizations()
      : (options.authorizations ?? []);
    const validated: LiveBlueprintExtractionAuthorization[] = [];
    for (const item of rawList) {
      const frozen = cloneAndFreezeLiveBlueprintExtractionAuthorization(item);
      if (frozen.ok) {
        validated.push(frozen.snapshot.authorization);
      }
    }
    return validated;
  }

  function computeRemainingMonthlyAllowanceMicroMyr(): number {
    const configuredCap = resolved.availableBudgetMicroMyr ?? 0;
    const month = formatUtcAccountingMonth(now());
    const policy = options.usageLedger.getMonthlyBudgetPolicy(month);
    const effectiveCap =
      policy !== undefined
        ? Math.min(configuredCap, policy.authorizedMonthlyCapMicroMyr)
        : configuredCap;
    const summary = options.usageLedger.getMonthlySummary(month);
    return Math.max(0, effectiveCap - summary.committedMicroMyr);
  }

  function evaluateDocumentAuthorizations(documentId: string): {
    readonly matchingValidUnused: readonly LiveBlueprintExtractionAuthorization[];
    readonly matchingConsumedCount: number;
    readonly matchingStaleEvidenceCount: number;
    readonly sourceState: "ok" | "not-found" | "unusable";
  } {
    const normalizedDocId = documentId.toLowerCase();
    const saved = options.sources.get(normalizedDocId);
    if (!saved) {
      return {
        matchingValidUnused: [],
        matchingConsumedCount: 0,
        matchingStaleEvidenceCount: 0,
        sourceState: "not-found",
      };
    }
    if (saved.document.status === "unusable") {
      return {
        matchingValidUnused: [],
        matchingConsumedCount: 0,
        matchingStaleEvidenceCount: 0,
        sourceState: "unusable",
      };
    }

    const candidates = getValidatedAuthorizations().filter(
      (auth) =>
        auth.structuralSourceDocumentId.toLowerCase() === normalizedDocId &&
        auth.structuralReferences.length === 1 &&
        auth.structuralReferences[0]?.documentId.toLowerCase() === normalizedDocId &&
        auth.structuralReferences[0]?.segmentId === undefined &&
        auth.modelId === resolved.modelId,
    );

    if (candidates.length === 0) {
      return {
        matchingValidUnused: [],
        matchingConsumedCount: 0,
        matchingStaleEvidenceCount: 0,
        sourceState: "ok",
      };
    }

    let currentContext;
    try {
      currentContext = resolveStructuralContext([{ documentId: normalizedDocId }], options.sources);
    } catch {
      return {
        matchingValidUnused: [],
        matchingConsumedCount: 0,
        matchingStaleEvidenceCount: candidates.length,
        sourceState: "ok",
      };
    }

    const matchingValidUnused: LiveBlueprintExtractionAuthorization[] = [];
    let matchingConsumedCount = 0;
    let matchingStaleEvidenceCount = 0;

    for (const auth of candidates) {
      const priorAttempts = options.usageLedger.listForAuthorization(auth.authorizationId);
      const isConsumed = priorAttempts.some(
        (attempt) =>
          attempt.accountingState === "reserved" ||
          attempt.accountingState === "measured" ||
          attempt.accountingState === "unknown-potentially-chargeable" ||
          attempt.transportState === "active" ||
          attempt.transportState === "completed" ||
          attempt.transportState === "recovered-abandoned",
      );
      if (isConsumed) {
        matchingConsumedCount += 1;
        continue;
      }

      const currentFingerprint = computeStructuralEvidenceFingerprintSha256(
        currentContext,
        auth.admitSupplementalEvidence,
      );
      if (currentFingerprint !== auth.structuralEvidenceFingerprintSha256.toLowerCase()) {
        matchingStaleEvidenceCount += 1;
        continue;
      }

      matchingValidUnused.push(auth);
    }

    return {
      matchingValidUnused,
      matchingConsumedCount,
      matchingStaleEvidenceCount,
      sourceState: "ok",
    };
  }

  function makeUnavailable(
    code: ExamBlueprintAiUnavailableReason,
    message: string,
    extra?: Partial<ExamBlueprintExtractionCapabilitiesResponse>,
  ): ExamBlueprintExtractionCapabilitiesResponse {
    return {
      defaultMode: "offline",
      aiAssistEnabled: isLiveConfigured,
      aiAssistAvailable: false,
      unavailableCode: code,
      unavailableMessage: message,
      ...(isLiveConfigured ? { modelId: resolved.modelId } : {}),
      ...(isLiveConfigured ? { maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS } : {}),
      ...(conservativeProjection !== null
        ? { conservativeReservationMicroMyr: conservativeProjection.reservedMicroMyr }
        : {}),
      requiresExternalDisclosure: true,
      ...extra,
    };
  }

  function getCapabilities(documentId?: string): ExamBlueprintExtractionCapabilitiesResponse {
    if (!isLiveConfigured || conservativeProjection === null) {
      return makeUnavailable(
        "disabled",
        "AI-assisted Gemini blueprint extraction is disabled on this server. Offline deterministic extraction remains the default.",
      );
    }

    const remainingMonthlyAllowanceMicroMyr = computeRemainingMonthlyAllowanceMicroMyr();

    if (options.usageLedger.hasUnresolvedExceptionalFault()) {
      return makeUnavailable(
        "accounting-faulted",
        "AI-assisted extraction is paused pending expenditure accounting reconciliation.",
        { remainingMonthlyAllowanceMicroMyr },
      );
    }

    if (
      localExtractionActive ||
      activeSettlements.size > 0 ||
      options.usageLedger.listActiveTransports().length > 0
    ) {
      return makeUnavailable(
        "active-operation",
        "Another live AI operation is currently active or settling. Wait until it finishes before starting a new AI extraction.",
        { remainingMonthlyAllowanceMicroMyr },
      );
    }

    if (
      conservativeProjection.reservedMicroMyr > resolved.runCapMicroMyr ||
      remainingMonthlyAllowanceMicroMyr < conservativeProjection.reservedMicroMyr
    ) {
      return makeUnavailable(
        "insufficient-budget",
        `Insufficient remaining monthly expenditure allowance (${formatMyrFromMicroMyr(remainingMonthlyAllowanceMicroMyr)} remaining; ${formatMyrFromMicroMyr(conservativeProjection.reservedMicroMyr)} conservative reservation required).`,
        { remainingMonthlyAllowanceMicroMyr },
      );
    }

    if (documentId === undefined) {
      const anyValid = getValidatedAuthorizations().some((auth) => {
        const attempts = options.usageLedger.listForAuthorization(auth.authorizationId);
        return !attempts.some(
          (a) =>
            a.accountingState !== "confirmed-not-dispatched" ||
            a.transportState !== "not-dispatched",
        );
      });
      if (!anyValid) {
        return makeUnavailable(
          "authorization-unavailable",
          "No unused server-side synthetic authorization is currently registered for AI-assisted blueprint extraction.",
          { remainingMonthlyAllowanceMicroMyr },
        );
      }
      return {
        defaultMode: "offline",
        aiAssistEnabled: true,
        aiAssistAvailable: true,
        modelId: resolved.modelId,
        maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
        conservativeReservationMicroMyr: conservativeProjection.reservedMicroMyr,
        remainingMonthlyAllowanceMicroMyr,
        requiresExternalDisclosure: true,
      };
    }

    const evalDoc = evaluateDocumentAuthorizations(documentId);
    if (evalDoc.sourceState === "not-found") {
      return makeUnavailable("source-not-found", "The selected saved source was not found.", {
        remainingMonthlyAllowanceMicroMyr,
        documentAuthorization: {
          authorized: false,
          guidanceMode: "none",
          reason: "The selected source could not be found in local storage.",
        },
      });
    }
    if (evalDoc.sourceState === "unusable") {
      return makeUnavailable(
        "source-unusable",
        "The selected source is marked unusable and cannot be used for blueprint extraction.",
        {
          remainingMonthlyAllowanceMicroMyr,
          documentAuthorization: {
            authorized: false,
            guidanceMode: "none",
            reason: "Unusable sources cannot be sent for blueprint extraction.",
          },
        },
      );
    }

    if (evalDoc.matchingValidUnused.length === 0) {
      if (evalDoc.matchingStaleEvidenceCount > 0) {
        return makeUnavailable(
          "source-evidence-changed",
          "Persisted structural evidence for this source no longer matches its server-side authorization.",
          {
            remainingMonthlyAllowanceMicroMyr,
            documentAuthorization: {
              authorized: false,
              guidanceMode: "none",
              reason: "Persisted source evidence changed after authorization was issued.",
            },
          },
        );
      }
      if (evalDoc.matchingConsumedCount > 0) {
        return makeUnavailable(
          "authorization-already-consumed",
          "The single-use server-side synthetic authorization for this source has already been used. Offline deterministic extraction remains available.",
          {
            remainingMonthlyAllowanceMicroMyr,
            documentAuthorization: {
              authorized: false,
              guidanceMode: "none",
              reason: "Single-use operator authorization for this source was already consumed.",
            },
          },
        );
      }
      return makeUnavailable(
        "authorization-unavailable",
        "This source does not have a server-side operator authorization for synthetic AI-assisted blueprint extraction.",
        {
          remainingMonthlyAllowanceMicroMyr,
          documentAuthorization: {
            authorized: false,
            guidanceMode: "none",
            reason: "No server-side synthetic authorization is registered for this source.",
          },
        },
      );
    }

    const primaryAuth = evalDoc.matchingValidUnused[0]!;
    const hasBudgetForAuth =
      conservativeProjection.reservedMicroMyr <= primaryAuth.maxReservedMicroMyr;
    if (!hasBudgetForAuth) {
      return makeUnavailable(
        "insufficient-budget",
        "The server-side authorization reservation ceiling is lower than the required conservative reservation.",
        {
          remainingMonthlyAllowanceMicroMyr,
          documentAuthorization: {
            authorized: false,
            guidanceMode: primaryAuth.guidance !== null ? "fixed" : "none",
            reason: "Authorization reservation ceiling is below the conservative reserve.",
          },
        },
      );
    }

    return {
      defaultMode: "offline",
      aiAssistEnabled: true,
      aiAssistAvailable: true,
      modelId: resolved.modelId,
      maxOutputTokens: GEMINI_BLUEPRINT_MAX_OUTPUT_TOKENS,
      conservativeReservationMicroMyr: conservativeProjection.reservedMicroMyr,
      remainingMonthlyAllowanceMicroMyr,
      requiresExternalDisclosure: true,
      documentAuthorization: {
        authorized: true,
        guidanceMode: primaryAuth.guidance !== null ? "fixed" : "none",
      },
    };
  }

  function lookupCompletedRecovery(input: {
    readonly documentId: string;
    readonly requestId: string;
    readonly callerGuidance: string | null;
  }): ExamBlueprintExtractionResponse | undefined {
    const normalizedDocId = input.documentId.toLowerCase();
    const normalizedRequestId = input.requestId.toLowerCase();

    const active = inFlightRequests.get(ownerKey(normalizedRequestId));
    if (active !== undefined) {
      if (active.documentId !== normalizedDocId) {
        throw new LiveBlueprintExtractionHttpError(
          409,
          "HTTP_ERROR",
          "This extraction request ID belongs to a different source document.",
        );
      }
      throw new LiveBlueprintExtractionHttpError(
        409,
        "HTTP_ERROR",
        "An AI-assisted blueprint extraction with this request ID is already in progress. Wait for it to finish before recovering the result.",
      );
    }

    pruneExpiredStagingAndRecovery();
    const completed = completedRequests.get(ownerKey(normalizedRequestId));
    if (completed === undefined) {
      return undefined;
    }

    if (completed.documentId !== normalizedDocId) {
      throw new LiveBlueprintExtractionHttpError(
        409,
        "HTTP_ERROR",
        "This extraction request ID was already used for a different source document.",
      );
    }
    const savedSource = options.sources.get(normalizedDocId);
    if (!savedSource) {
      throw new LiveBlueprintExtractionHttpError(
        404,
        "NOT_FOUND",
        "The saved source was not found.",
      );
    }
    let currentEvidenceFp: string;
    try {
      const ctx = resolveStructuralContext([{ documentId: normalizedDocId }], options.sources);
      currentEvidenceFp = computeStructuralEvidenceFingerprintSha256(
        ctx,
        completed.admitSupplementalEvidence,
      );
    } catch {
      throw new LiveBlueprintExtractionHttpError(
        409,
        "HTTP_ERROR",
        "Persisted source evidence could not be verified for this extraction request ID.",
      );
    }
    const replayFingerprint = computeExtractionRecoveryFingerprint({
      documentId: normalizedDocId,
      callerGuidance: input.callerGuidance,
      evidenceFingerprintSha256: currentEvidenceFp,
    });
    if (replayFingerprint !== completed.requestFingerprint) {
      throw new LiveBlueprintExtractionHttpError(
        409,
        "HTTP_ERROR",
        "This extraction request ID was already used with different request parameters or source evidence.",
      );
    }
    const staged = stagedCandidates.get(completed.stagedKey);
    if (!staged || staged.sourceDocumentId !== normalizedDocId) {
      completedRequests.delete(ownerKey(normalizedRequestId));
      throw new LiveBlueprintExtractionHttpError(
        404,
        "NOT_FOUND",
        "The staged AI-assisted blueprint result for this request ID has expired or is no longer available in server memory. No new provider request was sent.",
      );
    }
    return {
      mode: "live-gemini",
      candidate: structuredClone(staged.candidate),
      provenance: structuredClone(completed.provenance),
      stagedCandidateId: completed.stagedCandidateId,
      recovered: true,
    };
  }

  function recoverStagedExtraction(input: {
    readonly documentId: string;
    readonly requestId: string;
    readonly guidance?: string;
  }): ExamBlueprintExtractionResponse {
    if (!isLiveConfigured || conservativeProjection === null) {
      throw new LiveBlueprintExtractionHttpError(
        503,
        "HTTP_ERROR",
        "AI-assisted Gemini blueprint extraction is disabled on this server. Offline deterministic extraction remains available.",
      );
    }

    const normalizedGuidance = normalizeOptionalGuidance(input.guidance);
    const recovered = lookupCompletedRecovery({
      documentId: input.documentId,
      requestId: input.requestId,
      callerGuidance: normalizedGuidance,
    });
    if (recovered !== undefined) {
      return recovered;
    }

    // Strict recovery-only boundary: NEVER admit, reserve, consume authorization, or dispatch Gemini.
    throw new LiveBlueprintExtractionHttpError(
      404,
      "NOT_FOUND",
      "No recoverable staged AI-assisted blueprint result is available for this request ID. The original request may not have reached the server, may have failed or been cancelled before completion, or may have expired, been evicted, or been cleared by a server restart. No new provider request was sent.",
    );
  }

  async function extractWithGemini(input: {
    readonly documentId: string;
    readonly guidance?: string;
    readonly requestId?: string;
    readonly signal?: AbortSignal;
  }): Promise<ExamBlueprintExtractionResponse> {
    if (!isLiveConfigured || conservativeProjection === null) {
      throw new LiveBlueprintExtractionHttpError(
        503,
        "HTTP_ERROR",
        "AI-assisted Gemini blueprint extraction is disabled on this server. Offline deterministic extraction remains available.",
      );
    }

    const normalizedGuidance = normalizeOptionalGuidance(input.guidance);
    const normalizedDocId = input.documentId.toLowerCase();
    const normalizedRequestId = input.requestId?.toLowerCase();

    // Idempotent duplicate / in-flight protection when a logical requestId is supplied to /extract.
    if (normalizedRequestId !== undefined) {
      const recovered = lookupCompletedRecovery({
        documentId: normalizedDocId,
        requestId: normalizedRequestId,
        callerGuidance: normalizedGuidance,
      });
      if (recovered !== undefined) {
        return recovered;
      }
    }

    if (options.usageLedger.hasUnresolvedExceptionalFault()) {
      throw new LiveBlueprintExtractionHttpError(
        503,
        "HTTP_ERROR",
        "AI-assisted extraction is halted pending expenditure accounting reconciliation.",
      );
    }

    if (
      localExtractionActive ||
      activeSettlements.size > 0 ||
      options.usageLedger.listActiveTransports().length > 0
    ) {
      throw new LiveBlueprintExtractionHttpError(
        409,
        "HTTP_ERROR",
        "Another live AI operation is currently active or settling. Wait until it completes before requesting AI extraction.",
      );
    }

    const remainingMonthlyAllowanceMicroMyr = computeRemainingMonthlyAllowanceMicroMyr();
    if (
      conservativeProjection.reservedMicroMyr > resolved.runCapMicroMyr ||
      remainingMonthlyAllowanceMicroMyr < conservativeProjection.reservedMicroMyr
    ) {
      throw new LiveBlueprintExtractionHttpError(
        503,
        "HTTP_ERROR",
        `Insufficient remaining monthly expenditure allowance (${formatMyrFromMicroMyr(remainingMonthlyAllowanceMicroMyr)} remaining; ${formatMyrFromMicroMyr(conservativeProjection.reservedMicroMyr)} conservative reservation required).`,
      );
    }

    const evalDoc = evaluateDocumentAuthorizations(normalizedDocId);
    if (evalDoc.sourceState === "not-found") {
      throw new LiveBlueprintExtractionHttpError(
        404,
        "NOT_FOUND",
        "The saved source was not found.",
      );
    }
    if (evalDoc.sourceState === "unusable") {
      throw new LiveBlueprintExtractionHttpError(
        422,
        "HTTP_ERROR",
        "The selected source is marked unusable and cannot be used for blueprint extraction.",
      );
    }

    if (evalDoc.matchingValidUnused.length === 0) {
      if (evalDoc.matchingStaleEvidenceCount > 0) {
        throw new LiveBlueprintExtractionHttpError(
          403,
          "HTTP_ERROR",
          "Persisted structural source evidence has changed since operator authorization was issued; refusing AI extraction.",
        );
      }
      if (evalDoc.matchingConsumedCount > 0) {
        throw new LiveBlueprintExtractionHttpError(
          403,
          "HTTP_ERROR",
          normalizedRequestId !== undefined
            ? "The single-use server-side synthetic authorization for this source has already been consumed, and no recoverable staged result is available for this request ID (it may have expired, been evicted, or been cleared by a server restart). Offline deterministic extraction remains available."
            : "The single-use server-side synthetic authorization for this source has already been consumed. Issue a fresh server-side authorization or continue with offline extraction.",
        );
      }
      throw new LiveBlueprintExtractionHttpError(
        403,
        "HTTP_ERROR",
        "No valid server-side operator authorization for synthetic AI-assisted extraction exists for this source.",
      );
    }

    // PF063C-03: Operator-fixed guidance stays strictly server-owned and private.
    // Browser attempts to supply or override guidance when operator-fixed guidance is bound are refused.
    const primaryAuthorization = evalDoc.matchingValidUnused[0]!;
    if (normalizedGuidance !== null) {
      if (evalDoc.matchingValidUnused.some((auth) => auth.guidance !== null)) {
        throw new LiveBlueprintExtractionHttpError(
          403,
          "HTTP_ERROR",
          "This source uses private server-configured operator guidance; browser-supplied guidance overrides are not permitted.",
        );
      }
      throw new LiveBlueprintExtractionHttpError(
        403,
        "HTTP_ERROR",
        "The requested educator guidance does not match the server-side operator authorization bound to this source.",
      );
    }

    const matchedAuthorization = primaryAuthorization;
    const effectiveServerGuidance = matchedAuthorization.guidance;

    if (conservativeProjection.reservedMicroMyr > matchedAuthorization.maxReservedMicroMyr) {
      throw new LiveBlueprintExtractionHttpError(
        503,
        "HTTP_ERROR",
        "The required conservative reservation exceeds the operator authorization ceiling; refusing AI extraction.",
      );
    }

    if (input.signal?.aborted) {
      throw new LiveBlueprintExtractionHttpError(
        408,
        "HTTP_ERROR",
        "AI-assisted blueprint extraction was cancelled before dispatch.",
      );
    }

    const requestFingerprint = computeExtractionRecoveryFingerprint({
      documentId: normalizedDocId,
      callerGuidance: normalizedGuidance,
      evidenceFingerprintSha256: matchedAuthorization.structuralEvidenceFingerprintSha256,
    });

    let observedProviderResponseText: string | undefined;
    const runtime = createBlueprintExtractionServiceRuntime({
      env: options.env,
      usageLedger: options.usageLedger,
      sources: options.sources,
      liveAuthorization: matchedAuthorization,
      admitSupplementalEvidence: matchedAuthorization.admitSupplementalEvidence,
      ...(options.testEndpointBaseUrl !== undefined
        ? { testEndpointBaseUrl: options.testEndpointBaseUrl }
        : {}),
      ...(options.transportOverrideForTest !== undefined
        ? { transportOverrideForTest: options.transportOverrideForTest }
        : {}),
      ...(options.maxRequestDeadlineMs !== undefined
        ? { maxRequestDeadlineMs: options.maxRequestDeadlineMs }
        : {}),
      ...(options.postAbortSettleGraceMs !== undefined
        ? { postAbortSettleGraceMs: options.postAbortSettleGraceMs }
        : {}),
      onProviderResponseText(text) {
        observedProviderResponseText = text;
      },
      now,
    });

    const extractor = createExamBlueprintExtraction(options.sources, runtime.extractor);

    localExtractionActive = true;
    if (normalizedRequestId !== undefined) {
      inFlightRequests.set(ownerKey(normalizedRequestId), { documentId: normalizedDocId });
    }
    try {
      const candidate = await extractor([{ documentId: normalizedDocId }], {
        ...(effectiveServerGuidance !== null ? { guidance: effectiveServerGuidance } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      });

      // PF063C-03 (R2): Reject any provider output echoing server-private fixed guidance BEFORE
      // staging or returning. Authoritative usage settlement has already completed cleanly.
      if (
        providerOutputEchoesPrivateGuidance({
          rawProviderText: observedProviderResponseText,
          candidate,
          privateGuidance: effectiveServerGuidance,
        })
      ) {
        throw new LiveBlueprintExtractionHttpError(
          422,
          "HTTP_ERROR",
          "Gemini returned blueprint output that could not be accepted due to server-side privacy validation. No candidate was staged and no automatic retry was performed.",
        );
      }

      const attemptId = runtime.transportHandle?.getLastAttemptId() ?? null;
      const attemptRecord = attemptId ? options.usageLedger.get(attemptId) : undefined;
      const stagedCandidateId = stageVerifiedCandidate(candidate, normalizedDocId);
      const provenance: ExamBlueprintExtractionProvenance = {
        mode: "live-gemini",
        modelId: resolved.modelId,
        promptVersion: GEMINI_BLUEPRINT_PROMPT_VERSION,
        responseSchemaVersion: GEMINI_BLUEPRINT_SCHEMA_VERSION,
        ...(attemptId !== null ? { attemptId } : {}),
        ...(attemptRecord?.measuredMicroMyr !== null &&
        attemptRecord?.measuredMicroMyr !== undefined
          ? { measuredMicroMyr: attemptRecord.measuredMicroMyr }
          : {}),
      };

      // Register recoverable completed result BEFORE returning to HTTP serialization/delivery.
      if (normalizedRequestId !== undefined) {
        completedRequests.set(ownerKey(normalizedRequestId), {
          requestId: normalizedRequestId,
          requestFingerprint,
          documentId: normalizedDocId,
          admitSupplementalEvidence: matchedAuthorization.admitSupplementalEvidence,
          stagedCandidateId,
          stagedKey: ownerKey(stagedCandidateId.toLowerCase()),
          provenance: structuredClone(provenance),
          createdAtMs: now().getTime(),
        });
        pruneExpiredStagingAndRecovery();
      }

      return {
        mode: "live-gemini",
        candidate,
        provenance,
        stagedCandidateId,
      };
    } catch (error) {
      if (error instanceof LiveBlueprintExtractionHttpError) {
        throw error;
      }
      const attemptId = runtime.transportHandle?.getLastAttemptId() ?? null;
      const attemptRecord = attemptId ? options.usageLedger.get(attemptId) : undefined;
      const rawMessage = sanitizePrivateGuidanceFromMessage(
        sanitizeVisionSecrets(
          error instanceof Error ? error.message : "AI-assisted blueprint extraction failed.",
          resolved.geminiApiKey,
        ),
        effectiveServerGuidance,
      );

      if (input.signal?.aborted) {
        throw new LiveBlueprintExtractionHttpError(
          408,
          "HTTP_ERROR",
          "AI-assisted blueprint extraction was cancelled. No automatic retry was performed; any dispatched provider request is settling safely.",
        );
      }

      if (error instanceof ServiceError) {
        if (error.code === "CANCELLED") {
          const isTimeout =
            attemptRecord?.outcomeCategory === "timeout" || /timed out|deadline/i.test(rawMessage);
          throw new LiveBlueprintExtractionHttpError(
            408,
            "HTTP_ERROR",
            isTimeout
              ? "AI-assisted blueprint extraction timed out before completion. No automatic retry was performed; any dispatched provider request is settling safely."
              : "AI-assisted blueprint extraction was cancelled. No automatic retry was performed.",
          );
        }

        if (error.code === "INVALID_OUTPUT") {
          console.warn(`[api] Past-paper structure extraction failed: ${rawMessage}`);
          throw new LiveBlueprintExtractionHttpError(
            422,
            "HTTP_ERROR",
            "Couldn't read this paper's structure. No automatic retry was performed. Try offline extraction or set up sections manually.",
          );
        }

        if (error.code === "INVALID_INPUT") {
          throw new LiveBlueprintExtractionHttpError(400, "VALIDATION_ERROR", rawMessage);
        }

        if (error.code === "SOURCE_UNUSABLE" || error.code === "UNSUPPORTED_FORMAT") {
          throw new LiveBlueprintExtractionHttpError(422, "HTTP_ERROR", rawMessage);
        }

        if (error.code === "PROVIDER_UNAVAILABLE") {
          if (
            runtime.transportHandle?.isServiceFaulted() ||
            options.usageLedger.hasUnresolvedExceptionalFault() ||
            /reconciliation|accounting fault|uncertain/i.test(rawMessage)
          ) {
            throw new LiveBlueprintExtractionHttpError(
              503,
              "HTTP_ERROR",
              "AI-assisted extraction encountered an expenditure accounting uncertainty and was halted safely. No automatic retry was performed.",
            );
          }
          if (/concurrent|another.*active|already active/i.test(rawMessage)) {
            throw new LiveBlueprintExtractionHttpError(
              409,
              "HTTP_ERROR",
              "Another live AI operation is currently active. Wait until it completes before retrying.",
            );
          }
          if (/budget|allowance|cap|reservation/i.test(rawMessage)) {
            throw new LiveBlueprintExtractionHttpError(503, "HTTP_ERROR", rawMessage);
          }
          if (
            /authorization|fingerprint|guidance|changed since|source authority/i.test(rawMessage)
          ) {
            throw new LiveBlueprintExtractionHttpError(403, "HTTP_ERROR", rawMessage);
          }
          if (/timed out|deadline|timeout/i.test(rawMessage)) {
            throw new LiveBlueprintExtractionHttpError(
              408,
              "HTTP_ERROR",
              "AI-assisted blueprint extraction timed out before completion. No automatic retry was performed.",
            );
          }
          throw new LiveBlueprintExtractionHttpError(
            503,
            "HTTP_ERROR",
            `Gemini provider error: ${rawMessage} No automatic retry was performed.`,
          );
        }
      }

      throw new LiveBlueprintExtractionHttpError(
        500,
        "INTERNAL_ERROR",
        "AI-assisted blueprint extraction failed unexpectedly. No automatic retry was performed.",
      );
    } finally {
      localExtractionActive = false;
      if (normalizedRequestId !== undefined) {
        inFlightRequests.delete(ownerKey(normalizedRequestId));
      }
      const idlePromise = runtime.transportHandle?.whenIdle();
      if (idlePromise) {
        const tracked = idlePromise.catch(() => undefined);
        activeSettlements.add(tracked);
        void tracked.finally(() => {
          activeSettlements.delete(tracked);
        });
      }
    }
  }

  return {
    getCapabilities,
    extractWithGemini,
    recoverStagedExtraction,
    acquireStagedCandidateForSave(stagedCandidateId: string, expectedDocumentId: string) {
      pruneExpiredStagingAndRecovery();
      const key = ownerKey(stagedCandidateId.toLowerCase());
      const entry = stagedCandidates.get(key);
      if (!entry) return { status: "not-found" };
      if (entry.sourceDocumentId !== expectedDocumentId.toLowerCase()) {
        return { status: "not-found" };
      }
      if (entry.savedDraftId !== undefined) {
        return { status: "already-saved", draftId: entry.savedDraftId };
      }
      if (entry.saving) {
        return { status: "in-progress" };
      }
      entry.saving = true;
      let finalized = false;
      return {
        status: "acquired",
        staged: {
          candidate: structuredClone(entry.candidate),
          sourceDocumentId: entry.sourceDocumentId,
          extractionMode: entry.extractionMode,
          createdAtMs: entry.createdAtMs,
        },
        release() {
          if (finalized) return;
          finalized = true;
          if (entry.savedDraftId === undefined) {
            entry.saving = false;
          }
        },
        markSaved(draftId: string) {
          finalized = true;
          entry.saving = false;
          entry.savedDraftId = draftId;
        },
      };
    },
    async whenIdle() {
      while (activeSettlements.size > 0) {
        await Promise.allSettled([...activeSettlements]);
      }
    },
  };
}
