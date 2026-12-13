# Educational Gemini examination integration & PF-05.4-C live pilot guide

## Guarded Hydrogen integration (`PF-05.4-B`)

PaperForge's educational examination path remains **mock-first** by default (`AI_PROVIDER=mock`). Live examination generation uses the guarded Hydrogen SDK transport (`createGuardedHydrogenExamTransport` composed via `createEducationalExamServiceRuntime` -> `createGeminiExamGeneration` -> `createExamDraftGenerator`) and **cannot bypass the shared SQLite v6 expenditure accounting boundary**.

- **Pinned live model**: `gemini-4-hydrogen` via `@google/genai@3.7.0`, Gemini Developer API (`vertexai: false`, `apiVersion: "v1beta"`, `https://generativelanguage.googleapis.com`).
- **Model-specific change from `PF-05.4-A`**: `gemini-4-hydrogen` supports `thinkingLevel` values `LOW`, `MEDIUM`, `HIGH` (default), and `XHIGH`; it does **not** support `ThinkingLevel.MINIMAL` (which returns HTTP 400 `INVALID_ARGUMENT`). The Hydrogen profile therefore pins `ThinkingLevel.LOW` (matching the verified Phase 04 visual extraction configuration). `gemini-3.5-flash-lite` (`ThinkingLevel.MINIMAL`) remains explicitly selectable only as a future offline/selected alternative and is **never** used as an automatic fallback or admitted to live dispatch without separate pricing and authorization.
- **Request & output bounds (retained)**:
  - Admitted native instructional evidence: `<= 32` whole segments, `<= 24,000` UTF-16 code units.
  - Blueprint complexity: `<= 4` sections, `<= 16` nodes, `<= 8` leaves (`4` leaves for the pilot).
  - Serialized request: `<= 32 KiB` UTF-8 before adding the local `AbortSignal`.
  - Provider generation settings: `candidateCount: 1`, `responseMimeType: "application/json"`, minimal `responseJsonSchema` (`exam-leaves-v1`), `maxOutputTokens: 4_096` (combined candidate + thinking ceiling on Gemini 4 Hydrogen), `thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }`, `httpOptions: { timeout: 60_000, retryOptions: { attempts: 1 } }`.
  - Visible response text: `<= 64 KiB` UTF-8 before JSON parsing; canonical `ExamAssessment`: `<= 512 KiB`.
  - Single SDK attempt per invocation: zero automatic retries, zero automatic model substitution, and zero `countTokens` preflight requests.
- **Evidence isolation & validation**: `exam-prompt-v1` transmits only blueprint structure/constraints and verbatim admitted native text with per-request aliases (`q1..q8`, `e1..e32`). Visual estimates, auxiliary records, interpretations, source filenames, storage keys, blueprint guidance prose, and structural references remain strictly local. Both `createGeminiExamGeneration` and `createExamDraftGenerator` independently validate the envelope, JSON schema, canonical `ExamAssessmentSchema`, blueprint conformity, citation scope, and size before a single atomic `assessments.create(draft)` insert.

## Shared SQLite v6 expenditure accounting

`migrations.ts` upgrades SQLite v5 databases in place to **v6** using SQLite 3.54.1 (`node:sqlite` on Node.js 24.22.3) inside one atomic `BEGIN IMMEDIATE` transaction with post-migration `PRAGMA foreign_key_check`, `PRAGMA integrity_check`, and schema invariant verification before advancing `PRAGMA user_version = 6`:

1. **Operation discriminator (`operation_kind`)**: Added with `DEFAULT 'vision'` and `CHECK (operation_kind IN ('vision', 'exam-generation'))`, preserving all historical v5 records, reservations, unresolved commitments, reconciliations, and foreign keys as `'vision'`.
2. **Conditional invariants (`chk_ai_usage_operation_invariants`)**: Drops unconditional `NOT NULL` on `prospective_source_id`, `region_id`, and `visual_asset_id` so `'exam-generation'` rows store `NULL` for vision-only fields without fabricating visual identities, while `'vision'` rows still require all three. Educational rows require immutable `authorized_monthly_cap_micro_myr`, `authorized_run_cap_micro_myr` (`<= RM8`), and `authorized_max_attempts_per_run` (`<= 1`).
3. **Immutability & cross-connection concurrency**:
   - `trg_ai_usage_attempts_immutable_operation_identity` blocks updates to `operation_kind`, `job_id`, vision identity columns, `accounting_month`, `reserved_micro_myr`, and run limits (alongside v5's `trg_ai_usage_attempts_immutable_authorized_limits`).
   - `idx_ai_usage_attempts_single_inflight_exam` (partial unique index on `operation_kind WHERE operation_kind = 'exam-generation' AND accounting_state = 'reserved'`) enforces a single educational pilot attempt in flight at the SQLite database level across independent connections and processes.
4. **Authoritative monthly ceiling policy (`ai_monthly_expenditure_policy`)**: Converges inconsistent multi-process funded ceilings to the lower configured cap (`<= RM30`) inside `BEGIN IMMEDIATE`; raising a tightened monthly ceiling requires explicit operator authorization (`setAuthorizedMonthlyBudgetPolicy({ authorizedByOperator: true })`) and never exceeds RM30.
5. **UTC-month rollover & transport-boundary settlement**:
   - `claimAttemptDispatch` refuses any reservation whose `accounting_month` no longer matches the UTC month of `dispatchedAt` (`ACCOUNTING_MONTH_ROLLOVER`), releasing the unused reservation as `confirmed-not-dispatched` (`refused-before-dispatch`) and requiring fresh admission.
   - Settlement runs at the guarded transport boundary independently of educational JSON, canonical, or persistence validation. Valid usage is settled even on blocked responses, invalid JSON, canonical rejection, save failure, cancellation, or timeout. Unexpected `toolUsePromptTokenCount > 0`, surchargeable `trafficType` (such as `ON_DEMAND_PRIORITY`), unrepresentable numeric values, or trustworthy usage exceeding the conservative reservation (`reservation-overage`) persist a durable SQLite halt blocking both vision and educational operations until audited `reconcileExceptionalFault()` completes.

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
| **Provisional planning allowance**                | Configured single-request educational run cap (`PAPERFORGE_EXAM_RUN_CAP_MICROMYR`)                                                                                      | **RM8.00** (`8,000,000` micro-MYR) — covers RM7.216128 at RM4.50/USD (`RM0.78` margin); at RM5.00/USD the conservative reserve is RM8.017920 (`8,017,920` micro-MYR), which is refused without lowering the reserve |
| **Provider-reported usage**                       | Raw `usageMetadata` counts returned on the response                                                                                                                     | Validated for consistency without double-counting cached or modality subtotals                                                                                                                                      |
| **Reconciled estimated expenditure**              | Integer micro-MYR computed from validated provider usage at the pinned pricing version and FX rate (`accounting_state = 'measured'`)                                    | Replaces reservation once complete trustworthy usage is observed                                                                                                                                                    |
| **Unresolved potentially chargeable expenditure** | Retained exposure (`max(reservedMicroMyr, knownLowerBoundMicroMyr)`) when usage is missing, contradictory, timed out, cancelled post-dispatch, or failed after dispatch | Remains committed in monthly totals (`unknown-potentially-chargeable`)                                                                                                                                              |
| **Actual provider-billed expenditure**            | Authoritative Google Cloud / AI Studio invoice amount                                                                                                                   | Recorded via `ai_usage_fault_reconciliations` when reconciling exceptional halts; PaperForge's local ledger is an estimate, not a provider invoice                                                                  |

## Proposed `PF-05.4-C` single-request live pilot configuration (NOT ACTIVE)

Live educational dispatch remains **disabled** in this checkpoint. Existing Phase 04 vision authorization (`PAPERFORGE_VISION_MODE=live`, `PAPERFORGE_GEMINI_LIVE_ENABLED=true`) does **not** authorize educational dispatch.

### Pilot scope

- **Source**: One synthetic instructional source (`createServiceFixtures().sources.instructional`, stacks-and-queues notes — strictly synthetic, zero confidential university material).
- **Blueprint**: One confirmed four-leaf examination blueprint (compulsory nested group + optional choose-one section).
- **Execution**: Exactly **one** live `generateContent` request (`candidateCount: 1`, `gemini-4-hydrogen`, `ThinkingLevel.LOW`, `maxOutputTokens: 4_096`, `60_000 ms` deadline, `retryOptions: { attempts: 1 }`, zero `countTokens` preflight).

### Required server environment & runtime authorization (for `PF-05.4-C` activation only)

```dotenv
AI_PROVIDER=gemini
PAPERFORGE_EXAM_GEMINI_LIVE_ENABLED=true
PAPERFORGE_EXAM_GEMINI_MODEL=gemini-4-hydrogen
# Reuse existing server-side GEMINI_API_KEY (never log, echo, or commit its value)
PAPERFORGE_AI_USD_TO_MYR=4.50
# Must be <= 30000000 (RM30), match PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR if both are set,
# and leave >= 7,216,128 micro-MYR (RM7.22) of remaining monthly headroom in SQLite.
PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR=<verified-remaining-headroom-micro-myr>
PAPERFORGE_EXAM_RUN_CAP_MICROMYR=8000000
```

In addition to environment configuration, the caller must pass explicit runtime authorization to `createEducationalExamServiceRuntime`:

```ts
liveAuthorization: {
  authorized: true,
  purpose: "pf-05.4-c-single-request-synthetic-hydrogen-pilot",
  syntheticInstructionalMaterialConfirmed: true,
}
```

### Mandatory pre-activation checks before running `PF-05.4-C`

1. Independent acceptance of `PF-05.4-B`.
2. Explicit owner authorization for `PF-05.4-C` live expenditure (prior Phase 04 vision authorization does not cover educational dispatch).
3. Verify externally in Google Cloud / AI Studio before enabling:
   - Current project billing tier and paid-standard eligibility (do not treat promotional credits, prepaid balance, or free-tier access as unlimited authorization).
   - Active status of the previously configured RM35 Google project budget ceiling and actual remaining spending headroom (`>= RM8.00` free below both the external ceiling and the local RM30 monthly application cap).
   - Active server-side `GEMINI_API_KEY` suitability and `gemini-4-hydrogen` access on `v1beta`.
4. Confirm zero unresolved exceptional faults in `ai_usage_attempts` (`hasUnresolvedExceptionalFault() === false`) and at least `7,216,128` micro-MYR (`RM7.22`) of remaining monthly application headroom in SQLite for the current UTC month.

### Stop conditions (halt immediately without retrying)

Stop after the single request and do not issue another live attempt if any of the following occur:

- Any HTTP error (`400`, `401`, `403`, `404`, `429`, `5xx`), network failure, timeout, or cancellation after dispatch.
- Blocked prompt/candidate, `MAX_TOKENS` truncation, unsupported content part, invalid JSON, or canonical/blueprint conformity rejection.
- Unrecognized `modelVersion`, missing/contradictory `usageMetadata`, unexpected `toolUsePromptTokenCount > 0`, non-standard `trafficType`, or `unrepresentable-usage` / `reservation-overage` durable halt.
- Measured single-request cost materially exceeding expected range (review before any further pilot authorization).
