# Guarded Live Gemini Blueprint Extraction & PF-06.2C Pilot Handover

## 1. Overview & Default-Disabled Posture (`PF-06.2B`)

PaperForge's examination blueprint extraction path remains **offline/deterministic by default**. Live Gemini blueprint extraction reuses the accepted `PF-06.2A` structured adapter (`createGeminiBlueprintExtractor`, `blueprint-extract-prompt-v1`, `blueprint-extract-v1`, private aliases `e1..` / `r1..`, strict excerpt and structural validation, mandatory educator review) behind an independently gated, guarded `@google/genai` transport (`createGuardedHydrogenBlueprintTransport` composed via `createBlueprintExtractionServiceRuntime`).

- **Pinned live model**: `gemini-4-hydrogen` via `@google/genai@3.7.0`, Gemini Developer API (`vertexai: false`, `apiVersion: "v1beta"`, `https://generativelanguage.googleapis.com`).
- **Generation bounds**: `candidateCount: 1`, `responseMimeType: "application/json"`, `responseJsonSchema` (`blueprint-extract-v1`), `maxOutputTokens: 4_096` (combined candidate + thinking ceiling), `thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }`, `httpOptions: { timeout: 60_000, retryOptions: { attempts: 1 } }`, serialized request `<= 96 KiB`, visible response `<= 64 KiB`.
- **Zero hidden retries & zero silent fallback**: When `PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true`, configuration, authorization, accounting, or provider failures fail closed with `ServiceError` and **never** silently substitute the offline deterministic extractor or another model.
- **Public HTTP routes unchanged**: Existing `/api/v1/exams/blueprint-candidates/extract` and `/api/v1/exams/generate` routes remain offline/mock by default and perform zero live provider dispatch.

## 2. Independent Configuration Gate

Live blueprint extraction is controlled by dedicated server-side environment variables in [`apps/api/src/config/env.ts`](../../apps/api/src/config/env.ts):

| Variable                                   | Default             | Purpose & Validation                                                                                                                                                                                                                          |
| ------------------------------------------ | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED` | `false`             | Isolated opt-in boolean (`"true"` / `"false"`). Independent from both vision (`PAPERFORGE_VISION_MODE=live` + `PAPERFORGE_GEMINI_LIVE_ENABLED=true`) and exam generation (`AI_PROVIDER=gemini` + `PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true`). |
| `PAPERFORGE_BLUEPRINT_GEMINI_MODEL`        | `gemini-4-hydrogen` | Pinned strictly to verified priced models (`SUPPORTED_LIVE_EXAM_GEMINI_MODELS`).                                                                                                                                                              |
| `PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR`    | `8000000` (RM8)     | Single-request ceiling (`1..8_000_000` micro-MYR), must not exceed `PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR`.                                                                                                                                 |
| `GEMINI_API_KEY`                           | unset               | Required when `PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true`; never exposed in `safeSnapshot`, diagnostics, or child worker processes (`PAPERFORGE_BLUEPRINT_*` stripped via `isSensitiveCredentialEnvKey`).                                 |
| `PAPERFORGE_AI_USD_TO_MYR`                 | unset               | Required when live enabled (`0.01..1000`, must match `PAPERFORGE_VISION_USD_TO_MYR` if both set).                                                                                                                                             |
| `PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR`  | unset               | Required **total authorized funded UTC-month ceiling** (`1..30_000_000` micro-MYR / RM30 max), shared across vision, exam generation, and blueprint extraction.                                                                               |

## 3. Single-Use, Material-Bound Authorization (`LiveBlueprintExtractionAuthorization`)

Issued via `createSingleUseHydrogenBlueprintPilotAuthorization(...)` in [`apps/api/src/services/ai/blueprint-authorization.ts`](../../apps/api/src/services/ai/blueprint-authorization.ts), deep-cloned and recursively frozen at runtime and transport construction:

- **Identity & single-use fields**: `authorized: true`, `authorizationId` (UUIDv4, bound 1:1 with `runId`), `runId` (UUIDv4), `operationKind: "blueprint-extraction"`, `purpose`, `maxDispatches: 1`, `syntheticStructuralMaterialConfirmed: true` (explicit operator pilot attestation, not an automated confidentiality classifier).
- **Model & protocol fields**: `modelId`, `thinkingLevel` (`LOW`), `candidateCount: 1`, `maxOutputTokens` (`<= 4_096`), `promptVersion: "blueprint-extract-prompt-v1"`, `responseSchemaVersion: "blueprint-extract-v1"`, `admitSupplementalEvidence` (`boolean`), `guidance` (trimmed optional educator guidance or `null`), `maxReservedMicroMyr` (`1..8_000_000`).
- **Material bindings & exact outbound snapshot integrity (`PF-06.2B-R1`)**:
  1. `structuralSourceDocumentId` + `structuralReferences`: Exact canonical structural past-paper selection.
  2. `structuralEvidenceFingerprintSha256`: Canonical SHA-256 over the authoritative persisted SQLite structural evidence snapshot (`prepareStructuralEvidence`, plus `prepareSupplementalStructuralEvidence` when `admitSupplementalEvidence === true`), re-verified unconditionally against SQLite before reserving **and atomically inside the SQLite `BEGIN IMMEDIATE` dispatch-claim transaction (`PF-06.2B-R2` / `PF-06.2B-R3`)**. External, in-memory, or cached source readers are never substituted when the authoritative SQLite row is absent — no persisted source row in SQLite unconditionally means zero guarded provider dispatch (including for synthetic fixtures).
  3. `requestMaterialFingerprintSha256`: Canonical SHA-256 over ALL generation-relevant outbound provider material: `{ modelId, thinkingLevel, candidateCount, maxOutputTokens, responseMimeType, promptVersion, responseSchemaVersion, admitSupplementalEvidence, responseJsonSchema, systemInstruction, contents }` (including any embedded optional `guidance`).
  4. **Strict recursive outbound validation & detached immutable snapshot**: Both before reservation and immediately before `claimDispatch` (with zero awaits between final verification, dispatch claim, and SDK invocation), `validateAndFreezeAuthorizedBlueprintOutboundRequest()` strictly validates the complete permitted request shape (`model`, `contents`, `config`: `systemInstruction`, `responseMimeType: "application/json"`, plain-JSON `responseJsonSchema`, `candidateCount: 1`, `maxOutputTokens`, `thinkingConfig: { thinkingLevel }`, `httpOptions: { timeout?, retryOptions: { attempts: 1 } }`), rejects getter/accessor properties and any unknown generation-affecting fields (such as `thinkingConfig.includeThoughts`, `thinkingBudget`, sampling parameters, extra `httpOptions`, or extra top-level keys), and freezes an application-owned detached snapshot so caller-owned mutable containers can never alter the wire request. Direct `transportHandle.transport(...)` invocation enforces the exact same boundary as `runtime.extractor`.
  5. **Explicitly excluded transport-only runtime fields**:
     - `config.abortSignal` (non-serializable per-invocation cancellation handle).
     - `config.httpOptions.timeout` (bounded separately to `1..60_000 ms`; `retryOptions.attempts === 1` is enforced strictly).
  6. **Permitted `@google/genai` SDK-added wire fields**: When dispatching `sdkClient.models.generateContent(...)` from the detached immutable snapshot, the pinned `@google/genai@3.7.0` SDK wraps `contents` into `[{ role: "user", parts: [{ text }] }]`, wraps `systemInstruction` into `{ parts: [{ text }] }`, places `responseMimeType`, `responseJsonSchema`, `candidateCount`, `maxOutputTokens`, and `thinkingConfig` under `generationConfig`, and attaches standard transport headers (`x-goog-api-key`, `x-goog-api-client`, `user-agent`, `content-type`). No caller-injected generation parameters bypass the authorized snapshot.
  7. `authorization_binding_sha256`: Canonical SHA-256 over all authorization fields, persisted immutably in SQLite (`trg_ai_usage_attempts_immutable_authorization_binding`).

Authorization fails closed **before reservation and again immediately before dispatch** if absent, malformed, already consumed, containing unknown generation-affecting fields, mismatched in operation kind/model/thinking/tokens/guidance/supplemental admission/source evidence/request material, or if the conservative reservation exceeds `maxReservedMicroMyr`. Any post-reservation refusal settles the reservation as `confirmed-not-dispatched` (`refused-before-dispatch`, `0` micro-MYR, zero HTTP dispatch, zero leaked active transport).

## 4. SQLite v9 -> v10 Accounting & Cross-Operation Exclusion

[`apps/api/src/infrastructure/database/migrations.ts`](../../apps/api/src/infrastructure/database/migrations.ts) upgrades SQLite v9 databases to **v10** atomically inside `BEGIN IMMEDIATE` (with `PRAGMA foreign_keys` safely toggled outside the transaction for parent-table rebuild, `PRAGMA foreign_key_check`, `PRAGMA integrity_check`, and full trigger/index verification before advancing `user_version = 10`):

- Extends `ai_usage_attempts.operation_kind` to `('vision', 'exam-generation', 'blueprint-extraction')` while preserving all existing tables, rows, foreign keys, reconciliations, and immutability triggers.
- Adds `idx_ai_usage_attempts_single_inflight_blueprint` and `idx_ai_usage_attempts_single_inflight_educational` (enforcing at most one reserved or active transport across `'exam-generation'` and `'blueprint-extraction'` across all connections and processes) and extends `idx_ai_usage_attempts_single_use_authorization` across both educational operations.
- **Bidirectional cross-operation exclusion**:
  - Active `blueprint-extraction` transport blocks `vision` (`CONCURRENT_OPERATION_ACTIVE`, or `DURABLE_ACCOUNTING_FAULT` if unsettled) and blocks `exam-generation` (`CONCURRENT_OPERATION_ACTIVE`).
  - Active `vision` or `exam-generation` transport blocks `blueprint-extraction` (`CONCURRENT_OPERATION_ACTIVE`).
  - All three operation kinds share the single RM30 UTC monthly ledger (`ai_monthly_expenditure_policy`).

## 5. Reservation, Dispatch & Independent Late-Completion Lifecycle

1. **Pre-dispatch reservation**: `BlueprintExtractionExpenditureGuard.reserveBeforeDispatch()` computes the conservative `gemini-4-hydrogen` reservation (`1,048,576` uncached input tokens + `4,096` combined output/thinking tokens = **RM7.216128** / `7,216,128` micro-MYR at RM4.50/USD, never lowered to fit caps) and atomically inserts `accounting_state = 'reserved'`, `transport_state = 'not-dispatched'`, `operation_kind = 'blueprint-extraction'`.
2. **Pre-dispatch cancel/refusal**: Releases the reservation as `confirmed-not-dispatched` (`0` micro-MYR) without invoking the SDK.
3. **Atomic source-authority & dispatch commitment boundary (`PF-06.2B-R2`)**: `claimDispatch({ trackTransport: true, verifyAuthorityInTx })` executes inside a single SQLite `BEGIN IMMEDIATE` write transaction that revalidates durable faults, UTC-month alignment, authorization binding, single-use consumption, cross-operation exclusion, and budget limits, **reads the current persisted `source_documents` row directly on that transaction handle**, verifies source identity, `structuralEvidenceFingerprintSha256`, and exact outbound request material match, and only then stamps `dispatched_at` + `transport_state = 'active'` and commits before provider I/O begins (never holding a SQLite transaction open across network I/O):
   - **Source deletion or amendment committing before the boundary**: `claimAttemptDispatch` refuses atomically with `SOURCE_AUTHORITY_INVALID` (preserving `dispatched_at = NULL` and `transport_state = 'not-dispatched'`); `BlueprintExtractionExpenditureGuard.claimDispatch` settles the reservation as `confirmed-not-dispatched` / `refused-before-dispatch` (`0` micro-MYR, zero leaked active transport, zero provider HTTP dispatch).
   - **Atomic dispatch claim committing before a concurrent source change**: SQLite's `BEGIN IMMEDIATE` write lock prevents any separate connection from modifying `source_documents` between in-transaction authority verification and the dispatch stamp. Once the atomic claim commits, the dispatch commitment boundary has been crossed and the SDK sends strictly the detached, deeply frozen immutable outbound snapshot authorized at that boundary; subsequent post-commit source deletion cannot alter the in-flight request (note: `repositories.sources.save()` already rejects in-place document amendment, while blocking post-commit deletion of a specific un-drafted source during an active `blueprint-extraction` transport would require persisting `source_document_id` on `ai_usage_attempts` in a future schema migration).
   - **Database fault during atomic claim**: `inImmediateTransaction` rolls back cleanly (`dispatched_at = NULL`, `transport_state = 'not-dispatched'`), zero HTTP requests are dispatched, and the guard fails closed (`ACCOUNTING_UNCERTAIN`).
4. **Decoupled transport completion (independent of `onUsage`)**:
   - `createGeminiBlueprintExtractor`'s `dispatchOnce` aborts with `BLUEPRINT_DEADLINE_ABORT_REASON` on local deadline expiry, allowing `createGuardedHydrogenBlueprintTransport` to record `outcome_category = 'timeout'` (distinct from caller `'cancelled-after-dispatch'`).
   - Settlement happens at the transport boundary independently of `onUsage` and independently of PF-06.2A JSON/canonical/alias validation (so valid transport usage is still recorded even when provider output fails blueprint validation).
   - If the underlying request remains active past `postAbortSettleGraceMs`, the transport attempts to record interim `unknown-potentially-chargeable` / `unsettled-after-abort` while **holding `transport_state = 'active'` and local transport exclusion**. Final late completion (`settleLateCompletionAndCompleteTransport`) is independent of whether that interim write succeeded: it inspects actual durable state and atomically transitions either `reserved / active` (via `settleAttemptAndCompleteTransport`) or `unsettled-after-abort / active` (via `reconcileLateUnsettledAttemptAndCompleteTransport`) to final measured usage (or conservative failure exposure) + `transport_state = 'completed'` in one `BEGIN IMMEDIATE` transaction.
   - Late completion never mutates a later extraction operation, never delivers a stale candidate, and cannot be overwritten by delayed interim writes or duplicate/conflicting notifications.
   - If SQLite rejects final settlement (even after an earlier interim write failure), `transport_state = 'active'` and the conservative reserve stay held fail-closed, and `getPendingSettlementSummary(attemptId)` (`persistedToSqlite: false`) retains the authoritative final payload for idempotent `retryPendingSettlement(attemptId)` recovery without re-dispatching.

## 6. Recovery & Process Restart Behavior

- On startup, `createBlueprintExtractionServiceRuntime` calls `expenditureGuard.recoverAbandonedReservations(isPriorOwnerProcessConfirmedDead)`.
- Dead-owner `'reserved'` rows transition conservatively to `'unknown-potentially-chargeable'` / `'recovered-abandoned-reservation'` preserving `effective_micro_myr = reserved_micro_myr`, while **keeping `transport_state = 'active'`** on any already-dispatched attempt (exclusion never expires by elapsed time).
- Clearing an abandoned active transport requires explicit audited operator invocation of `recoverAbandonedActiveTransport(...)` with either `"retain-exceptional-halt"` or `"confirm-usage-unavailable-and-preserve-reserve"` (`confirmedNoKnownUnpersistedUsage: true`).

## 7. Remaining Unknowns Requiring a Controlled Live Pilot (`PF-06.2C`)

- Real `gemini-4-hydrogen` (`v1beta`) acceptance of the `blueprint-extract-v1` `responseJsonSchema` complexity and strictness (no live request was dispatched in `PF-06.2B`).
- Actual input/output/thinking token distribution and latency on synthetic past-paper fixtures at `ThinkingLevel.LOW` and `maxOutputTokens: 4_096`.
- Empirical adherence of live `gemini-4-hydrogen` outputs to private alias citations (`e1..` / `r1..`) and verbatim excerpt rules under `PF-06.2A` validation.

## 8. Procedure for a Separately Authorized Synthetic Live Pilot (`PF-06.2C`)

> Live dispatch is **NOT** active in `PF-06.2B`. Execute only after independent acceptance of `PF-06.2B` and explicit project-owner authorization for live expenditure using strictly synthetic examination documents.

1. Confirm externally in Google Cloud / AI Studio that paid-standard billing, the RM35 external project ceiling, remaining external headroom (`>= RM8.00`), and `gemini-4-hydrogen` `v1beta` access for `GEMINI_API_KEY` are healthy.
2. Inspect the local SQLite v10 ledger: verify `usageLedger.hasUnresolvedExceptionalFault() === false`, `usageLedger.listActiveTransports().length === 0`, and current UTC-month `committed + 7_216_128 <= C <= 30_000_000`.
3. Configure server environment:
   ```dotenv
   PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true
   PAPERFORGE_BLUEPRINT_GEMINI_MODEL=gemini-4-hydrogen
   PAPERFORGE_BLUEPRINT_RUN_CAP_MICROMYR=8000000
   # GEMINI_API_KEY configured server-side (never logged or committed)
   PAPERFORGE_AI_USD_TO_MYR=4.50
   PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR=<total-authorized-utc-month-ceiling-micro-myr>
   ```
4. Persist one strictly synthetic past-paper `SourceDocument` in the disposable/local SQLite database **before** issuing authorization (required unconditionally: guarded live dispatch refuses any non-persisted or external-reader-only source fixture with zero HTTP requests), issue one single-use authorization via `createSingleUseHydrogenBlueprintPilotAuthorization({ purpose, syntheticStructuralMaterialConfirmed: true, structuralReferences, sources: store.repositories.sources, admitSupplementalEvidence: false })`, construct `createBlueprintExtractionServiceRuntime({ env, usageLedger: store.usageLedger, sources: store.repositories.sources, liveAuthorization })`, and execute exactly one extraction through `createExamBlueprintExtraction(store.repositories.sources, runtime.extractor)(structuralReferences)`.
5. Record observed HTTP status, `usageMetadata`, settled `operation_kind = 'blueprint-extraction'` micro-MYR row, and `PF-06.2A` validation outcome; inspect and confirm any resulting candidate exclusively through the educator review workflow.

## 9. Mandatory Pilot Stop Conditions

> **Zero automatic continuation**: No further live provider attempt may be automatically initiated after ANY of the following conditions occurs. Halt the pilot immediately, preserve all local SQLite ledger rows and diagnostics, inspect root cause, and obtain explicit project-owner review before any subsequent live attempt.

1. **Ambiguous dispatch**: Any failure or error around `claimDispatch` or transport initiation where remote provider execution cannot be confirmed absent (`ACCOUNTING_UNCERTAIN`, `confirmed-not-dispatched` refused).
2. **Unresolved active transport**: Any row remaining in `transport_state = 'active'` (in `blueprint-extraction`, `exam-generation`, or `vision`) after abort grace or process restart. Do not bypass exclusion; await observed completion, run `retryPendingSettlement(attemptId)`, or perform audited operator recovery (`recoverAbandonedActiveTransport`) only after confirming originating process termination.
3. **Missing or invalid provider usage**: Any provider response missing trustworthy `usageMetadata`, containing negative/non-representable token counts (`unrepresentable-usage`), or returning an unrecognized/mismatched `modelVersion` (`unrecognized-model-version`).
4. **Failed or unsettled accounting**: Any SQLite persistence failure during interim timeout recording, final settlement, or late reconciliation (`SETTLEMENT_PERSISTENCE_FAILED`, `isServiceFaulted() === true`, `hasUnresolvedExceptionalFault() === true`, or retained `getPendingSettlementSummary(attemptId) !== null`).
5. **Provider timeout**: Any request reaching the local deadline (`timeout` / `hung-after-abort`) or hanging past `postAbortSettleGraceMs`. Wait for authoritative transport settlement or complete audited recovery rather than retrying.
6. **Unexpected request material**: Any strict outbound schema rejection, unknown generation-affecting field (`thinkingConfig.includeThoughts`, extra `config`/`httpOptions` keys), request fingerprint mismatch, or persisted structural evidence drift before dispatch.
7. **Exhausted expenditure allowance**: Any local SQLite monthly ceiling (`<= RM30` / `30_000_000` micro-MYR), single-run cap (`<= RM8` / `8_000_000` micro-MYR), `maxReservedMicroMyr` authorization cap, reservation overage (`reservation-overage`), or external Google Cloud / AI Studio RM35 ceiling / quota / billing refusal.

## 10. Server-Private Operator Guidance & Output Privacy Boundary (`PF-06.3C-R2`)

When an operator-issued `LiveBlueprintExtractionAuthorization` binds fixed `guidance`, PaperForge enforces a strict separation between server-private operational instructions, provider-transmitted prompt material, and browser-visible extraction results:

- **Server-private operator guidance**: Operator-bound `guidance` stays strictly on the server. It is omitted from `/api/v1/exams/blueprint-extraction/capabilities` (both available and unavailable responses), browser UI controls, recovery metadata, client error responses, and application logs. Browser attempts to supply or override guidance when operator-fixed guidance is bound are refused with `HTTP 403`.
- **Material intentionally transmitted to the external AI provider**: Only the authorized persisted structural evidence of the selected synthetic source document and the operator-bound `guidance` (covered verbatim by `requestMaterialFingerprintSha256`) are transmitted to Google Gemini (`gemini-4-hydrogen`, `v1beta`). The educator UI explicitly discloses when server-configured operator guidance will be sent alongside the source evidence.
- **Deterministically detectable provider output echoes**: Before staging or returning any Gemini extraction result, `live-blueprint-extraction.ts` inspects both the raw decoded provider JSON payload (including parsed JSON strings) and all canonical `ExamBlueprintCandidate` string fields (titles, section headings, instructions, labels, guidance, findings, uncertainties, and evidence strings) against normalized representations of server-private fixed guidance (Unicode NFKC, case-folded, collapsed whitespace, separator/punctuation-folded, compacted alphanumeric, and non-trivial `>= 12`-character clauses). Any detected echo is rejected fail-closed with a sanitized `HTTP 422` response and zero staged candidate, while preserving authoritative SQLite usage settlement and existing offline educator edits. Provider-derived error diagnostics are also scrubbed before reaching clients.
- **Explicit limitation — no absolute confidentiality guarantee**: Deterministic output screening cannot guarantee detection of arbitrary semantic paraphrases, translations, or model-invented synonyms of operator guidance. **Credentials, API keys, personal data, and genuinely confidential secrets must never be placed in AI extraction guidance.**

## 11. Recovery-Only Lookup vs. New Extraction Dispatch (`PF-06.3C-R2`)

- **`POST /api/v1/exams/blueprint-candidates/recover`** is a strictly synchronous recovery-only endpoint bound to `(documentId, requestId)` (plus optional `guidance` matching the original fingerprint). It has zero code path into new extraction admission, expenditure reservation, dispatch claiming, authorization consumption, or `@google/genai` SDK calls. Even if an unused valid operator authorization exists on the server, missing, never-reached, aborted, expired (`> 30 min`), evicted (`> 32` entries), or restart-lost recovery requests return `HTTP 404` with zero provider dispatches.
- Initiating a genuinely new paid extraction requires an explicit educator action through `POST /api/v1/exams/blueprint-candidates/extract` with fresh external-provider acknowledgment, a fresh logical `requestId`, and an unused server-side operator authorization.
