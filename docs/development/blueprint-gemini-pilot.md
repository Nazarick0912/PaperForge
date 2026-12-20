# Guarded Live Gemini Blueprint Extraction & PF-06.2C Pilot Handover

## 1. Overview & Default-Disabled Posture (`PF-06.2B`)

PaperForge's examination blueprint extraction path remains **offline/deterministic by default**. Live Gemini blueprint extraction reuses the accepted `PF-06.2A` structured adapter (`createGeminiBlueprintExtractor`, `blueprint-extract-prompt-v1`, `blueprint-extract-v1`, private aliases `e1..` / `r1..`, strict excerpt and structural validation, mandatory educator review) behind an independently gated, guarded `@google/genai` transport (`createGuardedHydrogenBlueprintTransport` composed via `createBlueprintExtractionServiceRuntime`).

- **Pinned live model**: `gemini-4-hydrogen` via `@google/genai@3.7.0`, Gemini Developer API (`vertexai: false`, `apiVersion: "v1beta"`, `https://generativelanguage.googleapis.com`).
- **Generation bounds**: `candidateCount: 1`, `responseMimeType: "application/json"`, `responseJsonSchema` (`blueprint-extract-v1`), `maxOutputTokens: 4_096` (combined candidate + thinking ceiling), `thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }`, `httpOptions: { timeout: 60_000, retryOptions: { attempts: 1 } }`, serialized request `<= 96 KiB`, visible response `<= 64 KiB`.
- **Zero hidden retries & zero silent fallback**: When `PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED=true`, configuration, authorization, accounting, or provider failures fail closed with `ServiceError` and **never** silently substitute the offline deterministic extractor or another model.
- **Public HTTP routes unchanged**: Existing `/api/v1/exams/extract-blueprint` and `/api/v1/exams/generate` routes remain offline/mock by default and perform zero live provider dispatch.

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
- **Material bindings (deterministic canonical SHA-256)**:
  1. `structuralSourceDocumentId` + `structuralReferences`: Exact canonical structural past-paper selection.
  2. `structuralEvidenceFingerprintSha256`: Canonical SHA-256 over the authoritative persisted SQLite structural evidence snapshot (`prepareStructuralEvidence`, plus `prepareSupplementalStructuralEvidence` when `admitSupplementalEvidence === true`), re-verified directly from SQLite before reserving or dispatching.
  3. `requestMaterialFingerprintSha256`: Canonical SHA-256 over ALL generation-relevant outbound provider material: `{ modelId, thinkingLevel, candidateCount, maxOutputTokens, responseMimeType, promptVersion, responseSchemaVersion, admitSupplementalEvidence, responseJsonSchema, systemInstruction, contents }` (including any embedded optional `guidance`).
  4. **Explicitly excluded transport-only runtime fields**:
     - `config.abortSignal` (non-serializable per-invocation cancellation handle).
     - `config.httpOptions.timeout` (bounded separately to `1..60_000 ms`; `retryOptions.attempts === 1` is enforced strictly).
  5. `authorization_binding_sha256`: Canonical SHA-256 over all authorization fields, persisted immutably in SQLite (`trg_ai_usage_attempts_immutable_authorization_binding`).

Authorization fails closed **before reservation and before dispatch** if absent, malformed, already consumed, mismatched in operation kind/model/thinking/tokens/guidance/supplemental admission/source evidence/request material, or if the conservative reservation exceeds `maxReservedMicroMyr`.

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
3. **Exclusive dispatch claim**: `claimDispatch({ trackTransport: true })` revalidates faults, UTC-month alignment, authorization binding, single-use consumption, cross-operation exclusion, and budget limits, and irreversibly stamps `dispatched_at` + `transport_state = 'active'` before SDK I/O.
4. **Decoupled transport completion (independent of `onUsage`)**:
   - `createGeminiBlueprintExtractor`'s `dispatchOnce` aborts with `BLUEPRINT_DEADLINE_ABORT_REASON` on local deadline expiry, allowing `createGuardedHydrogenBlueprintTransport` to record `outcome_category = 'timeout'` (distinct from caller `'cancelled-after-dispatch'`).
   - Settlement happens at the transport boundary independently of `onUsage` and independently of PF-06.2A JSON/canonical/alias validation (so valid transport usage is still recorded even when provider output fails blueprint validation).
   - If the underlying request remains active past `postAbortSettleGraceMs`, SQLite records `unknown-potentially-chargeable` / `unsettled-after-abort` while **holding `transport_state = 'active'` and local transport exclusion** until the underlying promise settles and `reconcileLateUnsettledAttemptAndCompleteTransport` commits final measured usage (or conservative failure exposure) + `transport_state = 'completed'` atomically in one transaction.
   - Late completion never mutates a later extraction operation or delivers a stale candidate.
   - If SQLite rejects settlement, `transport_state = 'active'` stays held fail-closed and `getPendingSettlementSummary(attemptId)` (`persistedToSqlite: false`) enables idempotent `retryPendingSettlement(attemptId)` without re-dispatching.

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
4. Persist one strictly synthetic past-paper `SourceDocument` in SQLite, issue one single-use authorization via `createSingleUseHydrogenBlueprintPilotAuthorization({ purpose, syntheticStructuralMaterialConfirmed: true, structuralReferences, sources: store.repositories.sources, admitSupplementalEvidence: false })`, construct `createBlueprintExtractionServiceRuntime({ env, usageLedger: store.usageLedger, sources: store.repositories.sources, liveAuthorization })`, and execute exactly one extraction through `createExamBlueprintExtraction(store.repositories.sources, runtime.extractor)(structuralReferences)`.
5. Record observed HTTP status, `usageMetadata`, settled `operation_kind = 'blueprint-extraction'` micro-MYR row, and `PF-06.2A` validation outcome; inspect and confirm any resulting candidate exclusively through the educator review workflow.
