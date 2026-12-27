# Educational Gemini examination integration & PF-05.4-C live pilot guide

## Guarded Hydrogen integration (`PF-05.4-B` / `PF-05.4-B-R1`–`R4`)

PaperForge's educational examination path remains **mock-first** by default (`AI_PROVIDER=mock`). Live examination generation uses the guarded Hydrogen SDK transport (`createGuardedHydrogenExamTransport` composed via `createEducationalExamServiceRuntime` -> `createGeminiExamGeneration` -> `createExamDraftGenerator`) and **cannot bypass the shared SQLite v7 expenditure accounting, single-use authorization, and durable transport exclusion boundaries**.

- **Pinned live model**: `gemini-4-hydrogen` via `@google/genai@3.7.0`, Gemini Developer API (`vertexai: false`, `apiVersion: "v1beta"`, `https://generativelanguage.googleapis.com`).
- **Model-specific change from `PF-05.4-A`**: `gemini-4-hydrogen` supports `thinkingLevel` values `LOW`, `MEDIUM`, `HIGH` (default), and `XHIGH`; it does **not** support `ThinkingLevel.MINIMAL` (which returns HTTP 400 `INVALID_ARGUMENT`). The Hydrogen profile therefore pins `ThinkingLevel.LOW` (matching the verified Phase 04 visual extraction configuration). `gemini-3.5-flash-lite` (`ThinkingLevel.MINIMAL`) remains explicitly selectable only as a future offline/selected alternative and is **never** used as an automatic fallback or admitted to live dispatch without separate pricing and authorization.
- **Request & output bounds (retained)**:
  - Admitted native instructional evidence: `<= 32` whole segments, `<= 24,000` UTF-16 code units.
  - Blueprint complexity: `<= 4` sections, `<= 16` nodes, `<= 8` leaves (`4` leaves for the pilot).
  - Serialized request: `<= 32 KiB` UTF-8 before adding the local `AbortSignal`.
  - Provider generation settings: `candidateCount: 1`, `responseMimeType: "application/json"`, minimal `responseJsonSchema` (`exam-leaves-v1`), `maxOutputTokens: 4_096` (combined candidate + thinking ceiling on Gemini 4 Hydrogen), `thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }`, `httpOptions: { timeout: 60_000, retryOptions: { attempts: 1 } }`.
  - Visible response text: `<= 64 KiB` UTF-8 before JSON parsing; canonical `ExamAssessment`: `<= 512 KiB`.
  - Single SDK attempt per invocation: zero automatic retries, zero automatic model substitution, and zero `countTokens` preflight requests.
- **Evidence isolation & validation**: `exam-prompt-v2` transmits only blueprint structure/constraints, a suggested `answerWords` length for each question (about 10 words a mark, sharing at most 600 words across the paper so it fits `maxOutputTokens`), and verbatim admitted native text with per-request aliases (`q1..q8`, `e1..e32`). Visual estimates, auxiliary records, interpretations, source filenames, storage keys, blueprint guidance prose, and structural references remain strictly local. Both `createGeminiExamGeneration` and `createExamDraftGenerator` independently validate the envelope, JSON schema, canonical `ExamAssessmentSchema`, blueprint conformity, citation scope, and size before a single atomic `assessments.create(draft)` insert.

## Single-use, material-bound pilot authorization (`OBS-54-02`)

Live educational dispatch requires a deeply frozen `LiveEducationalExamAuthorization` issued via `createSingleUseHydrogenExamPilotAuthorization(...)` from the exact confirmed `ExamBlueprint` and authoritative persisted SQLite instructional sources.

Reissue any authorization created before `exam-prompt-v2` because the prompt version changed.

- **Five independent pre-reservation validations**:
  1. **Exact authorized original instructional selection**: `resolveInstructionalContext` records the canonical original selection (`canonicalizeInstructionalSelection`) privately inside `evidence.ts` and propagates it intact through `prepareNativeTextContext` without leaking excluded references or metadata into the external Gemini request. Canonical reference semantics match `SourceReferenceListSchema`: case-insensitive UUID normalization (lowercased), rejection of duplicate `(documentId, segmentId ?? "")` entries, order sensitivity across distinct references, and strict distinction between whole-document `{ documentId }` and segment-level `{ documentId, segmentId }` selections (even when their admitted native-text projections are identical). Forged, cloned, or mutated `SourceContext` objects are rejected immediately.
  2. **Exact authoritative admitted evidence fingerprint (`admittedEvidenceFingerprintSha256`)**: Canonical SHA-256 over the admitted native-text projection (document IDs, statuses, scope, segment IDs, verbatim text, and locators), verified against both the incoming context and freshly re-read persisted SQLite sources.
  3. **Exact confirmed blueprint fingerprint (`blueprintId` + `blueprintFingerprintSha256`)**: Canonical SHA-256 over the full `ExamBlueprint`.
  4. **Exact outbound request material fingerprint (`requestMaterialFingerprintSha256`)**: Canonical SHA-256 over `{ promptVersion, responseSchemaVersion, systemInstruction, contents }`.
  5. **Authorized model & reservation bounds**: `authorizationId` (UUIDv4) bound 1:1 to `runId` (UUIDv4), `operationKind: "exam-generation"`, `modelId`, `thinkingLevel`, `candidateCount: 1`, `maxOutputTokens`, `maxDispatches: 1`, `maxReservedMicroMyr` (`<= RM8`), and operator attestation `syntheticInstructionalMaterialConfirmed: true` (an explicit operator attestation, not an automated confidentiality classifier).
- **Zero side effects on mismatch**: Rejected selections or mismatched materials create zero expenditure reservation, do not consume the authorization, issue zero SDK requests, and persist zero examinations; a subsequent invocation with the exact approved selection can still consume an otherwise unused authorization cleanly.
- **Immutability & authoritative re-verification**: Both `createEducationalExamServiceRuntime` and `createGuardedHydrogenExamTransport` deep-clone and freeze the authorization at construction time (preventing post-construction JS object mutation) and re-read persisted SQLite sources immediately before reserving so any change to source selection, persisted segment text, blueprint, model, or reservation bounds refuses dispatch before touching the SDK.
- **Durable single-use consumption & proven pre-dispatch failure policy**:
  - `reserveExamAttempt` binds `(authorization_id, job_id, authorization_binding_sha256)` 1:1 across all historical rows (preventing rebinding to different material or another run) and enforces single-use uniqueness (`idx_ai_usage_attempts_single_use_authorization`, `WHERE operation_kind = 'exam-generation' AND authorization_id IS NOT NULL AND accounting_state != 'confirmed-not-dispatched'`).
  - Once `claimAttemptDispatch` commits (`dispatched_at IS NOT NULL`, `transport_state = 'active'`), SQLite CHECK `chk_ai_usage_v7_lifecycle_and_auth` and trigger `trg_ai_usage_attempts_irreversible_dispatch` make consumption **irreversible**: cancellation, timeout, hung transport, provider error, invalid output, runtime reconstruction, or database reopening can never restore the consumed authorization. Any subsequent live request requires a separately issued `authorizationId` and `runId`.
  - **Proven pre-dispatch failure policy**: Only when non-dispatch is durably proven (`dispatched_at IS NULL`, `transport_state = 'not-dispatched'`, settled as `confirmed-not-dispatched` at `0` micro-MYR — for example pre-dispatch cancellation or UTC-month rollover refusal before `claimAttemptDispatch`) does the authorization remain unconsumed, and strictly for the exact same immutable `(authorizationId, runId, authorizationBindingSha256)`. Any ambiguous database error during `claimAttemptDispatch` fails closed (`ACCOUNTING_UNCERTAIN`), preserves consumption, and halts accounting.

## Shared SQLite v7 expenditure accounting & durable transport exclusion (`OBS-54-03`)

`migrations.ts` upgrades SQLite v5 and v6 databases in place to **v7** using SQLite 3.54.1 (`node:sqlite` on Node.js 24.22.3) inside one atomic `BEGIN IMMEDIATE` transaction with post-migration `PRAGMA foreign_key_check`, `PRAGMA integrity_check`, and schema invariant verification before advancing `PRAGMA user_version = 7`:

1. **Operation discriminator (`operation_kind`) & conditional invariants (v6, preserved)**: Historical records remain `'vision'`; educational `'exam-generation'` rows store `NULL` for vision-only fields and enforce immutable `authorized_monthly_cap_micro_myr`, `authorized_run_cap_micro_myr` (`<= RM8`), and `authorized_max_attempts_per_run` (`<= 1`).
2. **Immutable authorization binding (v7)**: Adds `authorization_id` and `authorization_binding_sha256` with `trg_ai_usage_attempts_immutable_authorization_binding` and `idx_ai_usage_attempts_single_use_authorization`.
3. **Decoupled durable transport lifecycle, conservative shared dispatch interlock & fail-closed atomic settlement (v7, unchanged schema)**: Adds `transport_state` (`'not-dispatched' | 'active' | 'completed' | 'recovered-abandoned'`), `transport_completed_at`, and `transport_recovery_audit_json` with `chk_ai_usage_v7_lifecycle_and_auth`, `trg_ai_usage_attempts_irreversible_dispatch`, and `trg_ai_usage_attempts_terminal_transport_state`.
   - `idx_ai_usage_attempts_single_inflight_exam` enforces cross-connection, cross-process single-in-flight educational exclusion while **`accounting_state = 'reserved' OR transport_state = 'active'`**.
   - **Conservative sequential cross-operation dispatch interlock (`OBS-54-03A`)**: Built directly on durable `transport_state = 'active'` (committed in SQLite inside `BEGIN IMMEDIATE` **before** any remote provider I/O — zero reliance on fallback accounting writes):
     - While an educational transport remains `'active'`: no additional educational request may reserve or dispatch, no new vision reservation may be admitted, and no previously reserved vision attempt may claim dispatch. Ordinary active educational execution (`accounting_state = 'reserved'`) returns temporary exclusion `CONCURRENT_OPERATION_ACTIVE` (distinct from permanent `DURABLE_ACCOUNTING_FAULT` / `ACCOUNTING_FAULTED`, and cleanly releases refused undispatched vision reservations as `confirmed-not-dispatched`); unsettled active educational attempts (`accounting_state = 'unknown-potentially-chargeable'`) return `DURABLE_ACCOUNTING_FAULT`.
     - Before reserving or claiming educational dispatch, `reserveExamAttempt` and `claimAttemptDispatch` verify inside `BEGIN IMMEDIATE` that no vision transport (`operation_kind = 'vision' AND transport_state = 'active'`) is currently active (`CONCURRENT_OPERATION_ACTIVE`).
     - Already-dispatched provider requests always retain the ability to settle and complete while the interlock is active; normal settlement releases temporary exclusion atomically upon committing `transport_state = 'completed'`.
   - **Fail-closed settlement invariant**: A dispatched attempt (educational **or** visual) with unresolved accounting settlement can **never** release durable transport ownership merely because the underlying provider promise completed. Normal response settlement (`settleAttemptAndCompleteTransport`) and post-grace late usage reconciliation (`reconcileLateUnsettledAttemptAndCompleteTransport`) commit the full measured expenditure, any required exceptional halt (`reservation-overage` / `unrepresentable-usage`), AND `transport_state = 'completed'` **atomically inside one `BEGIN IMMEDIATE` transaction**. `completeAttemptTransport` refuses releasing any educational or visual attempt with unresolved dispatched accounting.
   - **Behavior when SQLite rejects settlement/reconciliation (including double-write failure or late vision settlement failure)**: The transaction rolls back, preserving `transport_state = 'active'` and the prior financial commitment without needing any fallback write. Cross-operation dispatches remain durably blocked across independent SQLite connections and restarts. The owning guard (`EducationalExamExpenditureGuard` or `VisionExpenditureGuard`) retains the trustworthy unpersisted observation (`getPendingSettlementSummary(attemptId)` with `persistedToSqlite: false`) so `retryPendingSettlement(attemptId)` can atomically commit full measured expenditure and any exceptional halt idempotently without issuing another provider request.
4. **Conservative restart & operator transport recovery policy (`OBS-54-03B`)**:
   - Application restart alone does **not** prove a remote Gemini HTTP request has finished or whether normal/late settlement failed before process death.
   - `recoverAbandonedReservations()` transitions dead-owner `'reserved'` rows to `'unknown-potentially-chargeable'` / `'recovered-abandoned-reservation'` (preserving `effective_micro_myr = reserved_micro_myr`), while **preserving `transport_state = 'active'`** on any attempt whose `dispatched_at IS NOT NULL`.
   - Durable exclusion **never expires automatically by elapsed wall-clock time**, and any failed recovery transaction rolls back cleanly without releasing `transport_state = 'active'`.
   - Clearing an abandoned active transport requires explicit audited operator invocation of `usageLedger.recoverAbandonedActiveTransport(...)` (or `expenditureGuard.recoverAbandonedActiveTransport(...)`), confirming the originating process is dead and preserving all financial commitments and existing exceptional halts. For **every** dispatched educational attempt whose accounting remains unresolved (`accounting_state = 'reserved'`, `'recovered-abandoned-reservation'`, `'unsettled-after-abort'`, or any other non-exceptional `'unknown-potentially-chargeable'` state), ordinary silent recovery without an explicit `unsettledAccountingAction` is refused:
     - `"retain-exceptional-halt"` (required whenever unpersisted usage or potential overage cannot be ruled out): atomically sets `accounting_state = 'unknown-potentially-chargeable'`, `outcome_category = 'unrepresentable-usage'`, preserved reserve (`effective_micro_myr >= reserved_micro_myr`), `settled_at = COALESCE(settled_at, recoveredAt)`, and `transport_state = 'recovered-abandoned'` in one transaction, and asserts an unresolved durable exceptional halt exists in SQLite before `COMMIT` so shared admission stays halted until audited `reconcileExceptionalFault()` records verified provider billing. An audit record claiming `retain-exceptional-halt` can never commit without an actual durable exceptional halt.
     - `"confirm-usage-unavailable-and-preserve-reserve"`: requires explicit operator attestation `confirmedNoKnownUnpersistedUsage: true` (and is refused by the owning guard if known unpersisted usage is retained in memory), preserves full conservative `effective_micro_myr >= reserved_micro_myr` in `'unknown-potentially-chargeable'` (never `'measured'`), and records both disposition and residual billing uncertainty attestation in immutable `transport_recovery_audit_json`.
5. **Authoritative monthly ceiling policy (`ai_monthly_expenditure_policy`)**: Converges inconsistent multi-process configured ceilings to the lower cap (`<= RM30`) inside `BEGIN IMMEDIATE`; raising a previously tightened monthly ceiling is **never automatic** and requires explicit operator authorization (`setAuthorizedMonthlyBudgetPolicy({ accountingMonth, authorizedMonthlyCapMicroMyr, authorizedByOperator: true })`, always `<= RM30`).
6. **UTC-month rollover & transport-boundary settlement**: `claimAttemptDispatch` refuses any reservation whose `accounting_month` no longer matches the UTC month of `dispatchedAt` (`ACCOUNTING_MONTH_ROLLOVER`). Settlement runs at the guarded transport boundary independently of educational JSON, canonical, or persistence validation.

## Monthly ceiling vs. remaining headroom (`OBS-54-04`)

`PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR` and `PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR` configure the **total authorized funded monthly ceiling** for the current UTC month (`1..30,000,000` micro-MYR), **NOT** incremental remaining headroom. The runtime never adds existing local spend onto this value; instead, remaining local headroom is computed by subtracting existing UTC-month commitments from the effective monthly ceiling.

Distinguish all six quantities before setting environment variables or raising a persisted monthly policy:

| Quantity                                                       | Meaning                                                                                                                                                                                                                                             | Relationship / enforcement                                                                                                                                 |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Total authorized funded monthly ceiling**                 | Maximum cumulative local expenditure permitted across vision + educational operations in one UTC month (`PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR` / `PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR`, converged with `ai_monthly_expenditure_policy`). | Hard-capped at **RM30.00** (`30,000,000` micro-MYR). Automatically tightens downward on env drift; **never rises automatically**.                          |
| **2. Existing measured expenditure & outstanding commitments** | Sum of current UTC-month non-`confirmed-not-dispatched` rows in SQLite (`measured` + `reserved` + `unknown-potentially-chargeable`, using `verified_micro_myr` where reconciled).                                                                   | Queried via `usageLedger.getMonthlySummary(month).committedMicroMyr`.                                                                                      |
| **3. Remaining local ledger headroom**                         | Uncommitted local capacity still available this UTC month inside PaperForge's SQLite ledger.                                                                                                                                                        | `min(configured total ceiling, persisted policy ceiling) - existing UTC-month commitments`. Must be `>= 7,216,128` micro-MYR (`RM7.216128`) at RM4.50/USD. |
| **4. Actual external provider spending headroom**              | Remaining real funds/budget below Google Cloud / AI Studio's externally configured project ceiling (previously RM35; verify externally before activation).                                                                                          | Managed outside PaperForge; must independently cover existing + planned spend.                                                                             |
| **5. Individual educational run allowance**                    | Per-run single-request cap (`PAPERFORGE_EXAM_RUN_CAP_MICROMYR`, also bounded by `authorization.maxReservedMicroMyr`).                                                                                                                               | Default & hard max **RM8.00** (`8,000,000` micro-MYR); must not exceed total monthly ceiling.                                                              |
| **6. Required reservation**                                    | Conservative pre-dispatch SQLite commitment calculated from verified model input ceiling (`1,048,576` tokens) + configured combined output ceiling (`4,096` tokens) at configured FX.                                                               | **RM7.216128** (`7,216,128` micro-MYR) at RM4.50/USD. Never lowered to fit a smaller cap.                                                                  |

### Worked example (RM2 existing commitments + RM7.216128 Hydrogen pilot)

- **Incorrect configuration (conflating remaining headroom with total ceiling)**:
  - Existing UTC-month commitments in SQLite: **RM2.00** (`2,000,000` micro-MYR).
  - Operator mistakenly sets `PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR=8000000` (RM8, intending RM8 _additional_ headroom).
  - Effective total monthly ceiling: **RM8.00** -> actual remaining local ledger headroom: `RM8.00 - RM2.00 =` **RM6.00** (`6,000,000` micro-MYR).
  - Required Hydrogen reservation: **RM7.216128** (`7,216,128` micro-MYR) -> **correctly refused** (`MONTHLY_BUDGET_EXCEEDED`: `2,000,000 + 7,216,128 = 9,216,128 > 8,000,000`).
- **Correct configuration (setting total authorized monthly ceiling)**:
  - Existing UTC-month commitments in SQLite: **RM2.00** (`2,000,000` micro-MYR).
  - Authorized total monthly ceiling: **RM10.00** (`PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR=10000000`, matching `PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR` if vision live is also configured, and verified `<=` actual external provider capacity).
  - Actual remaining local ledger headroom: `RM10.00 - RM2.00 =` **RM8.00** (`8,000,000` micro-MYR).
  - Individual educational run allowance: **RM8.00** (`PAPERFORGE_EXAM_RUN_CAP_MICROMYR=8000000`).
  - Required Hydrogen reservation: **RM7.216128** (`7,216,128` micro-MYR) -> **admitted** (`2,000,000 + 7,216,128 = 9,216,128 <= 10,000,000`).
- **Raising an existing lower persisted policy**: If SQLite's `ai_monthly_expenditure_policy` for the current UTC month was already recorded at a lower ceiling (such as RM8 from an earlier run), merely changing `PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR` to `10000000` will **not** automatically raise the persisted ceiling (`enforceMonthlyBudgetCeiling` only inserts or tightens). Raising it to RM10 requires explicit operator authorization via `usageLedger.setAuthorizedMonthlyBudgetPolicy({ accountingMonth, authorizedMonthlyCapMicroMyr: 10_000_000, authorizedByOperator: true })` (still hard-capped `<= RM30`) in addition to setting the environment variable.

## Pricing, FX, and expenditure taxonomy

Verified `gemini-4-hydrogen` global paid-standard rates (`gemini-4-hydrogen-paid-standard-2026-12-06`, re-verified 2026-12-13):

| Component                 | Rate (USD / 1M tokens) | Notes                                                                                                       |
| ------------------------- | ---------------------: | ----------------------------------------------------------------------------------------------------------- |
| Uncached input            |                 \$1.50 | 1,048,576 unified context window                                                                            |
| Implicit cached input     |                \$0.075 | Automatic for shared prefix >= 4,096 tokens; never assumed pre-dispatch                                     |
| Output + thinking         |                 \$7.50 | `maxOutputTokens` caps combined candidate + thinking tokens (65,536 sync limit; 4,096 configured for pilot) |
| Conservative FX reference |           RM4.50 / USD | Explicit operator-configured integer micro-MYR (`10^-6 MYR`) rounding up via BigInt                         |

Distinct accounting quantities tracked by PaperForge:

| Quantity                                          | Meaning                                                                                                                                                                 | Pilot value (4-leaf stacks-and-queues fixture at RM4.50/USD)                                                                                                                                                        |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Expected cost**                                 | Unmeasured planning range for ~700–1,500 input + ~900–2,500 combined output/thinking tokens                                                                             | ~\$0.0078–\$0.0210 (~RM0.035–RM0.095)                                                                                                                                                                               |
| **Reserved exposure**                             | Pre-dispatch SQLite commitment from verified model input ceiling (`1,048,576` uncached) + configured combined output ceiling (`4,096`)                                  | \$1.603584 = **RM7.216128** (`7,216,128` micro-MYR)                                                                                                                                                                 |
| **Provisional planning allowance**                | Configured single-request educational run cap (`PAPERFORGE_EXAM_RUN_CAP_MICROMYR`) and `authorization.maxReservedMicroMyr`                                              | **RM8.00** (`8,000,000` micro-MYR) — covers RM7.216128 at RM4.50/USD (`RM0.78` margin); at RM5.00/USD the conservative reserve is RM8.017920 (`8,017,920` micro-MYR), which is refused without lowering the reserve |
| **Provider-reported usage**                       | Raw `usageMetadata` counts returned on the response                                                                                                                     | Validated for consistency without double-counting cached or modality subtotals                                                                                                                                      |
| **Reconciled estimated expenditure**              | Integer micro-MYR computed from validated provider usage at the pinned pricing version and FX rate (`accounting_state = 'measured'`)                                    | Replaces reservation once complete trustworthy usage is observed                                                                                                                                                    |
| **Unresolved potentially chargeable expenditure** | Retained exposure (`max(reservedMicroMyr, knownLowerBoundMicroMyr)`) when usage is missing, contradictory, timed out, cancelled post-dispatch, or failed after dispatch | Remains committed in monthly totals (`unknown-potentially-chargeable`)                                                                                                                                              |
| **Actual provider-billed expenditure**            | Authoritative Google Cloud / AI Studio invoice amount                                                                                                                   | Recorded via `ai_usage_fault_reconciliations` when reconciling exceptional halts; PaperForge's local ledger is an estimate, not a provider invoice                                                                  |

## Proposed `PF-05.4-C` single-request live pilot configuration (NOT ACTIVE)

Live educational dispatch remains **disabled** in this checkpoint. Existing Phase 04 vision authorization (`PAPERFORGE_VISION_MODE=live`, `PAPERFORGE_GEMINI_LIVE_ENABLED=true`) does **not** authorize educational dispatch.

### Pilot scope

- **Source**: One synthetic instructional source (`createServiceFixtures().sources.instructional`, stacks-and-queues notes — strictly synthetic, zero confidential university material), persisted in SQLite.
- **Blueprint**: One confirmed four-leaf examination blueprint (compulsory nested group + optional choose-one section).
- **Execution**: Exactly **one** live `generateContent` request (`candidateCount: 1`, `gemini-4-hydrogen`, `ThinkingLevel.LOW`, `maxOutputTokens: 4_096`, `60_000 ms` deadline, `retryOptions: { attempts: 1 }`, zero `countTokens` preflight).

### Exact steps to authorize and execute one synthetic Hydrogen request (for `PF-05.4-C` activation only)

1. **Confirm acceptance & external provider status**:
   - Confirm independent acceptance of `PF-05.4-B-R4` and explicit owner authorization for `PF-05.4-C` live expenditure.
   - Verify externally in Google Cloud / AI Studio: paid-standard billing eligibility (do not treat promotional credits, prepaid balance, or free-tier access as unlimited authorization), active status of the external RM35 Google project budget ceiling, actual external remaining spending headroom (`>= RM8.00`), and server-side `GEMINI_API_KEY` access to `gemini-4-hydrogen` on `v1beta`.
2. **Inspect local SQLite v7 ledger state for the current UTC month**:
   - Confirm `usageLedger.hasUnresolvedExceptionalFault() === false`.
   - Confirm `usageLedger.listActiveTransports("exam-generation").length === 0` and `usageLedger.listActiveTransports("vision").length === 0`.
   - Read `committed = usageLedger.getMonthlySummary(currentUtcMonth).committedMicroMyr` and `existingPolicy = usageLedger.getMonthlyBudgetPolicy(currentUtcMonth)?.authorizedMonthlyCapMicroMyr`.
   - Choose a **total authorized funded monthly ceiling** `C` such that `committed + 7_216_128 <= C <= 30_000_000` (and `C - committed <=` verified external provider spending headroom). For example, if `committed = 2_000_000` (RM2), choose `C = 10_000_000` (RM10, giving RM8 remaining local headroom).
   - If `existingPolicy !== undefined && existingPolicy < C`, explicitly authorize raising the persisted monthly ceiling once via `usageLedger.setAuthorizedMonthlyBudgetPolicy({ accountingMonth: currentUtcMonth, authorizedMonthlyCapMicroMyr: C, authorizedByOperator: true })` (never automatic).
3. **Configure server environment**:

```dotenv
AI_PROVIDER=gemini
PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true
PAPERFORGE_EXAM_GEMINI_MODEL=gemini-4-hydrogen
# Reuse existing server-side GEMINI_API_KEY (never log, echo, or commit its value)
PAPERFORGE_AI_USD_TO_MYR=4.50
# TOTAL authorized funded monthly ceiling for the current UTC month (<= 30000000 micro-MYR / RM30),
# NOT remaining headroom. Must satisfy: ceiling - existing_month_commitments >= 7,216,128 micro-MYR,
# and must match PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR if live vision is also configured.
PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR=<total-authorized-monthly-ceiling-micro-myr>
PAPERFORGE_EXAM_RUN_CAP_MICROMYR=8000000
```

4. **Issue one single-use, material-bound pilot authorization from persisted SQLite evidence** and construct the runtime with `sources: local.repositories.sources`:

```ts
const liveAuthorization = createSingleUseHydrogenExamPilotAuthorization({
  purpose: "pf-05.4-c-single-request-synthetic-hydrogen-pilot",
  syntheticInstructionalMaterialConfirmed: true, // Explicit operator attestation only
  blueprint: confirmedPilotBlueprint,
  instructionalReferences: pilotInstructionalReferences,
  sources: local.repositories.sources,
  maxReservedMicroMyr: 8_000_000,
});

const runtime = createEducationalExamServiceRuntime({
  env,
  usageLedger: local.usageLedger,
  sources: local.repositories.sources,
  liveAuthorization,
});
```

5. **Execute exactly once through `createExamDraftGenerator(local.repositories, runtime.generation)`** with the exact same `confirmedPilotBlueprint` and `pilotInstructionalReferences`. Once dispatch is claimed, `liveAuthorization.authorizationId` is irreversibly consumed in SQLite; disable `AI_PROVIDER=mock` / `PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=false` immediately afterward.

### Stop conditions (halt immediately without retrying)

Stop after the single request and do not issue another live attempt if any of the following occur:

- Any HTTP error (`400`, `401`, `403`, `404`, `429`, `5xx`), network failure, timeout, hung transport (`unsettled-after-abort`), or cancellation after dispatch.
- Blocked prompt/candidate, `MAX_TOKENS` truncation, unsupported content part, invalid JSON, or canonical/blueprint conformity rejection.
- Unrecognized `modelVersion`, missing/contradictory `usageMetadata`, unexpected `toolUsePromptTokenCount > 0`, non-standard `trafficType`, or `unrepresentable-usage` / `reservation-overage` durable halt.
- Measured single-request cost materially exceeding expected range (review before any further pilot authorization).
- Any strict outbound schema rejection, unknown generation-affecting field (`tools`, `temperature`, `thinkingConfig.includeThoughts`, extra `httpOptions`, getters/symbols, or tampered `responseJsonSchema`), request fingerprint mismatch, or persisted instructional evidence drift detected inside atomic `claimDispatch()`.
- Any unresolved active transport (`transport_state = 'active'`) across `exam-generation`, `blueprint-extraction`, `vision`, or `slide-generation`, or any SQLite settlement persistence failure requiring operator reconciliation.

---

## Integrated application workflow (`PF-06.4C`)

`PF-06.4C` integrates the guarded `gemini-4-hydrogen` examination generation engine into PaperForge's HTTP API, SQLite v13 persistence layer, and Module 1 → Module 3 frontend workflow while preserving **offline deterministic mock generation (`mode: "mock"`) as the default**.

### 1. Server-side configuration & operator authorization loading

Live examination generation remains **disabled by default** on startup in [`apps/api/src/index.ts`](../../apps/api/src/index.ts). Enabling it requires explicit server-side configuration (never controlled from browser requests, and never containing committed credentials):

```dotenv
AI_PROVIDER=gemini
PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true
PAPERFORGE_EXAM_GEMINI_MODEL=gemini-4-hydrogen
# Server-side GEMINI_API_KEY configured privately on the host (never logged or committed)
PAPERFORGE_AI_USD_TO_MYR=4.50
PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR=<total-authorized-utc-month-ceiling-micro-myr>
PAPERFORGE_EXAM_RUN_CAP_MICROMYR=8000000
# Optional server-local JSON file containing operator-issued LiveEducationalExamAuthorization record(s)
PAPERFORGE_EXAM_AUTHORIZATION_FILE=.data/exam-authorizations.json
```

- `PAPERFORGE_EXAM_AUTHORIZATION_FILE` is stripped from spawned child worker processes (`isSensitiveCredentialEnvKey`) and parsed fail-closed by `loadOperatorExamAuthorizationsFromFile()` (`<= 256 KiB`; accepts a single authorization object, an array, or `{ authorizations: [...] }`; malformed entries are ignored fail-closed).
- Browser clients cannot supply model IDs, API keys, prompts, custom endpoints, budgets, or authorization objects (`GenerateExamAssessmentRequestSchema` uses `z.strictObject` and rejects unknown keys with `400 VALIDATION_ERROR`).
- Before dispatch, `gemini-exam-transport.ts` validates and deeply freezes the outbound request snapshot via `validateAndFreezeAuthorizedExamOutboundRequest()`, enforces cross-operation durable active-transport exclusion across `exam-generation`, `blueprint-extraction`, `vision`, and `slide-generation`, re-verifies persisted SQLite instructional evidence atomically inside `claimDispatch()` (`verifyAuthorityInTx`), and reconciles late provider completions via `settleLateCompletionAndCompleteTransport()` even if an interim `unsettled-after-abort` write failed.
- If a final or late SQLite settlement write fails after dispatch, `LiveExamGenerationController` retains the owning guarded transport handle and unpersisted settlement payload in memory until authoritative settlement succeeds, exposing strictly server-side `listPendingSettlements()`, `getPendingSettlementSummary(attemptId)`, and idempotent `retryPendingSettlement(attemptId)` recovery (never exposed as an unauthenticated browser HTTP route, never re-dispatching Gemini, and never retroactively creating an assessment after a failed caller request). Following process loss, conservative audited operator recovery (`recoverAbandonedActiveTransport()`) remains required.

### 1a. Operator-only settlement recovery on a running server (`PF-06.4C-R2` / `R3`)

When `startServer()` starts with live Gemini examination generation enabled (`AI_PROVIDER=gemini` and `PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true`), it starts a separate local-only operator control server bound to an ephemeral `127.0.0.1` port (`apps/api/src/modules/exam/settlement-admin.ts`) and atomically claims exclusive ownership of `<DATA_DIR>/exam-settlement-admin.json` (`O_CREAT | O_EXCL`) containing a per-process 256-bit CSPRNG bearer token (removed on graceful shutdown only by the matching owner identity; never created when live generation is disabled).

- **Exclusive single-owner recovery channel per `DATA_DIR`**: Only one live examination server may own `<DATA_DIR>/exam-settlement-admin.json`. A second conflicting launcher using the same `DATA_DIR` (even on a different HTTP port) fails startup before binding its HTTP listener or accepting paid generation requests, without replacing or removing the active owner's descriptor. Stale descriptors are reclaimed only when **both** the owning PID is confirmed dead (`ESRCH`) **and** its loopback control port confirms `ECONNREFUSED` under a serialized reclaim lock; corrupt, incomplete, or uncertain active descriptors are never taken over automatically.
- **Local-operator trust boundary & platform prerequisites (fail-closed before token publication)**:
  - **Windows**: POSIX `0o600` is ignored by NTFS and is never relied upon. Before creating the descriptor or writing any bearer token, the server inspects effective Windows DACLs via locale-independent Security Identifiers (SIDs) and refuses startup if `<DATA_DIR>` grants explicit or inherited access to any SID outside `{ currentOperatorUserSid, S-1-5-18 (NT AUTHORITY\SYSTEM), S-1-5-32-544 (BUILTIN\Administrators) }`, if `<DATA_DIR>`'s parent grants write/delete/replacement rights to any unauthorized SID, or if the newly claimed 0-byte descriptor cannot be locked with a protected (non-inheriting) owner-only DACL before token bytes are written. If your `DATA_DIR` inherits `BUILTIN\Users` (`S-1-5-32-545`) or another local user account, lock it down first using your SID (`whoami /user`):
    ```powershell
    icacls "<DATA_DIR>" /inheritance:r /grant:r "*<CURRENT_USER_SID>:(OI)(CI)(F)" "*S-1-5-18:(OI)(CI)(F)" "*S-1-5-32-544:(OI)(CI)(F)"
    ```
    Note: Windows `SYSTEM` (`S-1-5-18`) and local `Administrators` (`S-1-5-32-544`) remain within the OS-level host trust boundary; Windows PowerShell / `.NET` ACL inspection must be available (otherwise startup fails closed).
  - **POSIX (Linux / macOS)**: `<DATA_DIR>` must be a physical non-symlink directory owned by the operator UID with mode `0o700` (zero group/other bits), its parent must not be group/world-writable without the sticky bit, and the descriptor is enforced as `0o600` (`fchmodSync` + `fstatSync`) before token bytes are written. Local `root` remains within the OS-level host trust boundary.
- **Browser & request isolation**: The control server is separate from the main Hono app (`app.ts`) and rejects all browser-originated headers (`Origin`, `Referer`, `Cookie`, `Sec-Fetch-Site`, `Sec-Fetch-Dest`, `Sec-Fetch-User`), `OPTIONS` preflights, invalid `Host`, missing/invalid `X-PaperForge-Admin-Intent: exam-settlement-recovery`, invalid bearer tokens, and any caller-supplied usage measurements or extra JSON fields.

If a live examination generation request fails with HTTP `503` due to a temporary SQLite settlement write fault, recover the retained measurement **against the already-running server without restarting it**:

```bash
# 1. Inspect retained pending settlements on the running server
pnpm exam:settlement-recovery list
# (or pass --data-dir <dir> if using a non-default DATA_DIR)

# 2. Inspect a specific pending attempt summary
pnpm exam:settlement-recovery get <attemptId>

# 3. After resolving the transient SQLite fault, commit the retained exact measurement
#    (idempotent; exits 0 when settled, 1 if the fault persists or requires audited recovery;
#    dispatches 0 Gemini requests and creates 0 assessments)
pnpm exam:settlement-recovery retry <attemptId>
```

If the server process terminated before recovery completed, `exam-settlement-admin.json` is absent (or a restarted server holds no in-memory payload) and `retry` refuses with `CONFLICTING_SETTLEMENT`; use conservative audited operator recovery (`recoverAbandonedActiveTransport()`) instead.

### 2. HTTP endpoints (local-only guarded under `/api/v1/exams`)

All endpoints enforce loopback `Host`, `Origin`, `Cache-Control: no-store`, and `X-PaperForge-Intent: exam-generation` on `POST` mutations:

| Endpoint                                | Method | Purpose & safety contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/api/v1/exams/generation/capabilities` | `GET`  | Read-only availability check accepting optional `blueprintId=<uuid>` and repeatable `ref=<docId>\|<docId>:<segId>` (max `32`, only with `blueprintId`). Reports truthful `liveEnabled`, `liveAvailable`, `unavailableCode`, `modelId`, `maxOutputTokens`, `conservativeReservationMicroMyr`, `remainingMonthlyAllowanceMicroMyr`, and `selectionAuthorization` without exposing credentials, `authorizationId`, `runId`, `purpose`, or fingerprints.                                                         |
| `/api/v1/exams/generate`                | `POST` | Generates and atomically persists a validated `ExamAssessment`. Defaults to `mode: "mock"`. For `mode: "live-gemini"`, requires `externalProviderAcknowledged: true` and a UUIDv4 `requestId`, returns `503` when live is disabled (never substituting mock), `403` when unauthorized/consumed/stale, `422` on invalid provider output (zero assessments persisted, usage settled), `201` on fresh commit with safe `execution` metadata, and `200` (`deduplicated: true`) on idempotent `requestId` replay. |
| `/api/v1/exams/generate/recover`        | `POST` | **Strict synchronous recovery-only** lookup (`RecoverGeneratedExamRequestSchema`: `{ blueprintId, instructionalReferences, requestId }`). Has zero execution path into generation admission, reservation, authorization consumption, or Gemini SDK dispatch. Returns `200` (`deduplicated: true`) for an already committed draft, preserves the recovery record across transient SQLite `500` read errors, returns `409` on blueprint/selection mismatch, and returns `404` when absent without dispatching. |
| `/api/v1/exams/assessments` & `/:id`    | `GET`  | Lists and retrieves persisted examination assessments with truthful three-way `generationProvenance` (`"mock" \| "live-gemini" \| "unknown"`).                                                                                                                                                                                                                                                                                                                                                               |

### 3. SQLite v13 provenance & Module 3 editor / PDF export integration

- **SQLite schema `v13`** (`migrations.ts`, `repositories.ts`): Additive v12 → v13 migration extends `exam_assessment_provenance.generation_mode` to `('mock', 'live-gemini')` while preserving all existing rows, foreign keys, indexes, and immutability triggers. `assessments.createGeneratedExam({ assessment, generationMode, confirmedBlueprintId })` inserts the canonical `ExamAssessment` and its immutable provenance row atomically in one transaction. Legacy assessments without a provenance row remain `"unknown"` (never inferred as `"mock"` or `"live-gemini"`).
- **Frontend opt-in workflow (`ExamGenerationPanel.tsx`, `GeneratedExamView.tsx`, `ExamPage.tsx`)**:
  - Offline deterministic mock remains the default primary action.
  - Opt-in live Gemini checks `/api/v1/exams/generation/capabilities` for the current confirmed blueprint and instructional selection, invalidates stale capability responses and clears explicit acknowledgment whenever the selection changes, renders backend-reported model/token/reservation/allowance disclosure (never hardcoding monetary amounts), allocates a fresh `requestId` per explicit live action, prevents duplicate submissions and automatic paid retries, and uses strictly `/api/v1/exams/generate/recover` for interrupted-response recovery.
  - Directory, blueprint history, and assessment preview distinguish `"mock"` (`Offline mock`), `"live-gemini"` (`Live Gemini` + safe backend `execution` metadata), and `"unknown"` (neutral legacy assessment without inferring live generation from `isMockGenerated === false`).
- **Exam Studio & PDF export**: Persisted live-generated exams open directly via `/exams/:assessmentId`. Educators can edit question prompts, marking schemes, and titles, save and reload across restarts, and export A4 Question Paper and Marking Scheme PDFs (`POST /api/v1/assessments/:id/export/pdf`) with **zero additional Gemini requests**. Provenance immutability (`generation_mode = 'live-gemini'`) and source/blueprint protections (`409` on tampering or delete) remain enforced throughout.

### 4. Current limitations

- **Default-disabled live execution**: Live Gemini generation is disabled unless explicitly enabled and accompanied by server-side operator-issued single-use synthetic authorizations (`PAPERFORGE_EXAM_AUTHORIZATION_FILE`); institutional/confidential university materials remain strictly prohibited from external transmission.
- **Process-scoped recovery cache**: Logical `requestId -> assessmentId` recovery entries are held in bounded in-memory controller state (`MAX_COMPLETED_LIVE_GENERATIONS = 200`), surviving lost HTTP responses and transient SQLite read failures during a server lifetime; after a full process restart, committed assessments remain durably persisted in SQLite and inspectable through `GET /api/v1/exams/assessments`.
- **Whole-document instructional selection UI**: `ExamGenerationPanel` currently submits whole-document instructional references (`{ documentId }`); segment-level selection UI is not yet exposed (backend contracts and `getExamGenerationCapabilities` already accept `<docId>:<segId>`).
- **Offline verification scope**: After `pnpm build`, run the manual verifier with `node apps/api/scripts/verify-live-exam-e2e.mjs --offline`. It signs in to a disposable local account, uploads synthetic PDFs in Sources, confirms a plan in the exam composer, and exercises Exam Studio and PDF export. It checks SQLite against the current migration version and reopens persistence to verify the saved exam. SDK requests go to a synthetic loopback server. Real-model accuracy requires a separately authorized live pilot under the stop conditions above.
