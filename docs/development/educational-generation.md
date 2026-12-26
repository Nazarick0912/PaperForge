# Offline educational generation integration

The backend factories use deterministic excerpt-based templates. Fresh IDs are assigned locally. Educators review content, citations, and marking guidance before use.

The [educational Gemini integration & pilot guide](./educational-gemini-pilot.md) covers both the guarded Hydrogen examination adapter (`PF-05.4-B`) and the integrated `PF-06.4C` application workflow (default offline mock, opt-in live Gemini capabilities/disclosure/recovery endpoints, SQLite v13 provenance, Module 3 editor handoff, and mandatory live-pilot stop conditions).

## Offline blueprint extraction

PF-06.1 implements the backend [exam extraction workflow](../../apps/api/src/modules/exam/README.md#extract-a-candidate). Its default `createOfflineBlueprintExtractor()` reads structural signals deterministically. The optional service guidance field has no effect on these rules. The workflow takes only references and call options.

### Evidence and authority

1. `resolveStructuralContext` in `services/ai/structural-evidence.ts` requires one persisted whole-document reference. It uses the source repository and `resolveSourceContext` to validate the snapshot and preserve canonical order, segment IDs, available locations, warnings and selected provenance.
2. `prepareStructuralEvidence` checks the issued object's identity and contents against a detached private copy. It returns a fresh copy for each use. Generic, copied, modified and instructional contexts are ineligible. The workflow checks integrity again after the adapter returns.
3. Interpret legacy plain text with a provenance warning and enriched text only when its trusted origin is native. A native mark register must have two explicit question and marks columns in either order, single-cell spans, readable values, top-level numeric labels and numeric allocations. Count its original cell strings and caption once. Resolve an explicit section owner or a globally unique slot before applying any rows. Compare the complete set of proposals per slot in hundredths. Equivalent allocations agree. Disputed rows cannot fill missing marks or displace reliable native allocations.
4. Retain the position, identity, kind, origin and provenance of omitted records separately. Report excluded recovered text and tables, unsupported native tables, equations, charts and figures. Recovered text and unsupported tables block review completion. Other visual omissions normally warrant inspection. A record that a reading admits as supplemental evidence is not reported as excluded. One blocking finding lists the admitted records that no part of the plan cites. A source with no eligible evidence fails with `SOURCE_UNUSABLE`. Auxiliary material, interpretations, visual descriptors and image bytes stay outside the adapter projection.

The provisional limits are 10,000 canonical entries including omissions and 24,000 UTF-16 code units of admitted text. PDF lines can occupy separate entries. Each source JSON snapshot and prepared representation must fit 4 MiB in UTF-8 to bound metadata, projections and warnings. The candidate including excerpts and review issues must fit 256 KiB, matching the quiz content budget and allowing less space than a full examination with answers. Oversized inputs or outputs fail as a whole. Measure representative papers before revising these limits.

### Recognition and review

The scanner recognizes English Section and Part headings, explicit Q and Question numbers, delimited numbered questions with nearby marks, alphabetic and Roman subparts, combined labels, bracketed allocations and explicit mark units. It handles inline questions and adjacent fragments. A missing page or excluded entry interrupts association. It treats document content as data and never fills generation guidance from question prose. Marking notes and answers are excluded heuristically.

The scanner checks complete choice instructions and adjacent qualifiers. It accepts wording such as “Answer any two of the following three questions” and checks the stated count against the recovered section. Group constraints, mixed compulsory/optional rules and subpart alternatives require educator resolution. Ordinary requests to choose examples in a question stem leave the section rule intact. Quoted strings, array indices and incidental references do not establish question boundaries. An opening label can introduce an imperative such as “Refer to Question 2”. A consecutive unmarked list starting at 1 can remain inside an open explicit question when a subsequent allocation and the next boundary support that reading. A line such as “2. Explain” that prints no mark counts as a question when its number continues the sequence and a first part or the next question follows. An adapter that leaves such a question out gets a required check naming it. Ambiguous numbered lines still require review.

A section can also number its questions without printing any marks, as multiple-choice sections do. The scanner accepts the run when the section states how many questions it has, calls them multiple choice or prints a total. Otherwise it accepts only the numbers followed by a list of answers. One number may be missing here and there, and the numbering check still reports it. A number in another style, such as `6)` after `5.`, joins the run when it fills a hole or follows the end. Other numbers stay for review unless they are page numbers or a list inside a question. A list without answers gets one check, on its first number. A run supported only by a section total gets one required check. The marks stay blank because none were printed.

Lines around a marker decide what it opens. `a)` and `i)` open parts under a question, as `(a)` does. `A.` and `a.` never do. `a)` lines are parts when they carry their own marks, have parts of their own are announced as in “Answer both parts”, or set separate tasks such as “Explain its use”. A last line worth more than one mark also makes them parts, unless the question asks for a choice or the answers are true and false. Otherwise they are answers, and a single mark after the last one belongs to the question. In a multiple-choice section, markers are answers unless at least two of them carry marks. Marks in a section heading, such as “Section A (30 marks)”, are a section total. “Mark 1.50 out of 2.00” in a quiz review is worth 2 marks. Scores, grades and attempt totals are ignored. The Gemini pilot's request keeps the earlier reading because its authorization covers that wire.

For ambiguous alphabetic and Roman labels, the interpreter uses the active path, neighboring sequences and available indentation. Explicit top-level continuations require a matching active question in the same section on consecutive PDF pages.

The interpreter builds a three-level tree with application-issued UUIDs. Group allocations become printed totals. Clear answer-all and equal-mark choose-N sections are supported. Leaf allocations use exact hundredths. Reconciliation uses integer sums for known subtrees and the canonical calculator for a complete provisional plan. An unknown basis warrants review unless **both** comparable totals rule it out. Missing allocations remain absent. A matching sum never clears an independent numbering or page gap.

Blocking issues cover unresolved structure, invalid choices, conflicting totals and unreliable or missing allocations. Provenance limitations and nonstructural omissions remain visible as warnings. Labels survive in applicable issue excerpts. Canonical numbering still derives from hierarchy. The workflow checks the root document, every issue reference and target, and exact excerpt membership in an admitted text segment or register value. Citation membership alone cannot establish interpretation accuracy.

Before adapter dispatch, `observeStructuralEvidence` reads a detached authoritative projection. It records source limitations, forward numbering gaps, unsupported answering clauses and recognized totals with basis, owner cues and segment evidence. Limitations with one cause and severity form one issue that names every affected place, and so do the numbering gaps in a section. Messages describe the problem without internal warning codes. A printed parent allocation can precede relative or combined child labels, including across a verified continuation. After the integrity and schema checks, `enforceObservations` restores mandatory issues and printed totals. An unsupported clause clears the proposed policy and instructions on the affected section. “Answer all questions in both sections” is a compulsory rule for every section. A section that prints a conflicting choice of its own needs review. Fragmented qualifiers retain separate source citations. A missing section leaves a blocking issue on the candidate. Required marks remain indeterminate without a valid policy.

A colon after a complete choice rule keeps a recognized qualifier in the same clause, including across adjacent source fragments. A colon followed directly by a question label still separates the rule from the question.

Named sections resolve by unique printed designation. The offline interpreter privately binds top-level groups to printed numbers for the issued source context. The workflow reuses this binding only while the validated section trees match the detached interpreter snapshot. Without that binding a question total can be restored only when the source section has one unique question and the corresponding candidate section contains just one group. Multiple possible owners require review. Unverified competing group totals are removed and flagged. Reconciliation runs after restoration and the 256 KiB limit applies again to the final candidate. Matching totals do not certify individual leaf allocations or completeness.

The regression papers in `apps/api/tests/helpers/blueprint-corrections.ts` are synthetic recreations. The same scanner supplies observations and offline interpretation, so a missed signal may affect both. Future adapters need a verified source mapping for automatic group association in multi-question sections. Educators still need to check unusual layouts, ambiguous citations and mixed registers.

Layouts with interleaved marking material, unusual numbering, implicit choices, merged-cell tables or ambiguous reading order need educator review. The synthetic cases in `apps/api/tests/helpers/exam-structural-sources.ts` exercise supported forms without establishing institutional accuracy. PF-06.2A supplies a structured AI-assisted adapter behind the same `ExamBlueprintExtractor` interface using an injected offline transport.

## Structured AI blueprint extraction (PF-06.2A — offline injected provider)

`createGeminiBlueprintExtractor({ transport, ... })` in `apps/api/src/services/ai/gemini-blueprint.ts` implements `ExamBlueprintExtractor` over an explicitly injected transport without reading credentials, constructing a live SDK client, issuing network requests, or writing to SQLite. The default `createExamBlueprintExtraction(sources)` mode remains deterministic offline (`createOfflineBlueprintExtractor()`). Provider failures, deadlines, malformed envelopes, or invalid payloads fail closed with sanitized `ServiceError` codes (`PROVIDER_UNAVAILABLE`, `INVALID_OUTPUT`, `CANCELLED`, `INVALID_INPUT`) and **never** silently fall back to deterministic extraction.

### Provider contract and versions

- **Request prompt version**: `blueprint-extract-prompt-v1` (`GEMINI_BLUEPRINT_PROMPT_VERSION` in `services/ai/gemini-blueprint-prompt.ts`).
- **Response schema version**: `blueprint-extract-v1` (`GEMINI_BLUEPRINT_SCHEMA_VERSION` in `services/ai/gemini-blueprint-response.ts`).
- **Pinned model profiles**: defaults to `gemini-4-hydrogen` (`ThinkingLevel.LOW`); `gemini-3.5-flash-lite` (`ThinkingLevel.MINIMAL`) is explicitly selectable for offline tests; unknown models are refused with `INVALID_INPUT`. Single attempt (`retryOptions: { attempts: 1 }`), `candidateCount: 1`, `responseMimeType: "application/json"`, `maxOutputTokens: 4_096`, `deadlineMs <= 60_000`.
- **Provider-facing JSON Schema (`buildGeminiBlueprintResponseSchema()`)**: finite, non-recursive 3-level schema (root -> sections -> top-level items -> sub-items -> Level-3 leaves) with explicit `additionalProperties: false`, `required`, enums, and `anyOf` nullability. Omits `$schema`, `$ref`, `maxItems`, `minItems`, `pattern`, and length keywords for `@google/genai@3.7.0` / `gemini-4-hydrogen` grammar compatibility; omits UUID, aggregate mark, confirmation, and generation-guidance fields so the provider cannot emit them. Authoritative cardinality and string bounds are enforced locally by `GeminiBlueprintResponsePayloadSchema`.

### Evidence alias policy and projection limits

- **Private operation-local aliases**: native entries receive sequential aliases `e1..eN` in canonical document order; when opt-in supplemental projection is enabled, eligible recovered/table entries receive distinct aliases `r1..rM`. Internal UUIDs (`documentId`, `segmentId`, `visualAssetIds`), `fileName`, storage paths, OOXML `sourcePart`/`relationshipId`, `aiProvenance`, `interpretation`, `visualAssets`, `auxiliaryContent`, `unresolvedVisuals`, and raw image bytes are never transmitted.
- **Projected payload contents**: `documentStatus`, sanitized `sourceWarnings`, `omittedEvidence` counts/locations, independently derived `observedFacts` (section headings, question sequences, printed totals, unsupported constraint fragments — all keyed by alias), ordered native `evidenceEntries` (text and supported 2-column mark registers with physical location and `breakBefore`), separated `supplementalEvidence` (`[]` by default), and clearly separated optional `educatorGuidance` (`<= 500` chars, never concatenated into `systemInstruction`). All document and guidance text is framed strictly as untrusted data.
- **Provisional wire and cardinality limits** (separate from PF-06.1 internal 10,000-entry / 24,000-unit / 4 MiB limits and the 256 KiB candidate limit):
  - Native provider entries: `<= 512` (`MAX_BLUEPRINT_PROVIDER_ENTRIES`). This applies to the pilot only. [OpenAI-compatible requests](./openai-compatible-models.md) use a compact format above it.
  - Serialized provider request (`{ model, contents, config }` excluding `abortSignal`): `<= 96 KiB` UTF-8 (`MAX_BLUEPRINT_REQUEST_BYTES`). Measured representative 4-page multi-section exam (`R2-K` / `E10`) fits comfortably under both request and response caps. **Known limitation**: realistic heavily fragmented papers (many short line-level segments with per-entry JSON wrappers and multi-byte UTF-8 text) can reach the 96 KiB serialized request ceiling before reaching the 24,000 UTF-16 text budget; these provisional limits and the `4_096`-token output ceiling remain unchanged pending live pilot evaluation.
  - Raw visible provider response text: `<= 64 KiB` UTF-8 (`MAX_GEMINI_BLUEPRINT_RESPONSE_BYTES`).
  - Local response cardinality caps (`BLUEPRINT_RESPONSE_LIMITS`): `<= 16` sections, `<= 64` top-level items/section, `<= 32` children/group, `<= 256` total nodes, `<= 8` stated totals/owner, `<= 128` uncertainties, `<= 16` aliases/entity.

### Recovered and structured evidence policy

- **Default (`admitSupplementalEvidence: false`)**: strictly native-only (matches PF-06.1). AI-recovered text, native non-register tables, AI-recovered tables, equations, figures, and charts remain excluded, summarized only in `omittedEvidence`, and any response citing `r*` is rejected with `INVALID_OUTPUT`.
- **Opt-in (`admitSupplementalEvidence: true`)**: admits bounded eligible records captured privately in deeply frozen snapshots during `resolveStructuralContext` without exposing them on the public `SourceContext` or weakening offline extraction:
  - Eligible kinds: `ai` recovered text (`recoveredText`), native non-register tables (`<= 40` rows, `<= 12` columns, `<= 200` cells), and `ai` tables within the same grid caps with explicit `"text" | "empty" | "unreadable"` cell states.
  - Bounds: `<= 64` supplemental entries, `<= 12,000` supplemental UTF-16 code units, combined native + supplemental text `<= 24,000` UTF-16 code units. Oversized tables, `equation`, `figure`, and `chart` records remain excluded.
  - Safeguards: distinct `r*` aliases and explicit `origin` (`"ai"` vs `"native"`), preserved `uncertainty`, `limitations`, and `extractionLosses`, zero `interpretation` / visual descriptors / image bytes, immutable deeply frozen snapshots on storage and fresh detached reads on final excerpt validation (mutations to caller-retrieved copies or nested table cells cannot alter final validation), mandatory PF-06.1 blocking completeness issues retained intact, independent workflow-level enforcement of every targeted entity-to-supplemental dependency (surviving deletion, downgrade, replacement, entity removal, or section mutation — promoting conservatively to `candidate.id` if an affected entity disappears or changes), and `r*` aliases can never establish trusted native group ownership. They do not cancel it either: a question with a unique native label keeps the total printed on it when some of its parts cite `r*`. Each entity gets one supplemental finding, with its remaining passages in `additionalSourceReferences`.
  - **Deferral**: pure scan-only sources with zero native entries remain `SOURCE_UNUSABLE` in `resolveStructuralContext` to preserve PF-06.1 offline safeguards; supporting zero-native scanned papers requires a separate explicitly authorized scan-only structural mode.

### Canonical conversion, authority boundary, and verified source-to-candidate associations

- **Application-controlled operation lifecycle & plan isolation (`PF-06.2A-R1` / `R2`)**:
  - No general-purpose registration setter is exported.
  - `buildGeminiBlueprintPrompt` binds each issued plan to its `SourceContext` and authoritative `admitSupplementalEvidence` decision inside a private `WeakMap` (`issuedPlans`) holding detached `structuredClone` snapshots of `evidence`, `observations`, `sourceIndex`, `aliases`, and `admittedSupplementalSegmentIds`. `readAuthoritativeBlueprintPlan(plan, context)` always returns fresh detached container copies (`Map`/`Set`/nested indices), so mutating containers on the public `BlueprintPromptPlan` or on a returned reader view cannot alter private authoritative plan state.
  - `createExamBlueprintExtraction` opens a single-use per-operation token (`beginBlueprintExtractionOperation` / `endBlueprintExtractionOperation`) recording the operation's authoritative `allowSupplementalEvidence` policy.
  - **Pre-dispatch effective admission**: `createGeminiBlueprintExtractor` resolves `effectiveAdmitSupplemental = admitSupplementalEvidence && initialOp?.allowSupplementalEvidence !== false` **before** calling `buildGeminiBlueprintPrompt` or invoking `transport`. Under an explicit native-only operation (`allowSupplementalEvidence: false`), both direct and wrapped supplemental-capable extractors construct a strictly native-only request (`supplementalEvidence: []`, zero `r*` aliases, zero recovered/table content transmitted).
  - **Single conversion & originating operation identity**: before async dispatch, `createGeminiBlueprintExtractor` captures the originating active operation (`initialOp`) and claims its single conversion slot (`conversionClaimed = true`), rejecting any second provider conversion attempt inside the same operation with `INVALID_INPUT` before dispatch. On completion—and again before recording `verifiedExtractions`—it re-verifies that `initialOp` is still active and unclosed for `structuralSources`, preventing expired, cancelled, or unowned conversions from writing verification records into any subsequent operation. `endBlueprintExtractionOperation` cleans up only entries matching its own token across success, rejection, cancellation, deadline expiration, response validation failure, and final candidate validation failure.
  - **Conversion-bound trust resolution & final workflow integrity (`PF-06.2A-R2` / `R3`)**: `createExamBlueprintExtraction` resolves `resolveVerifiedExtractionTrust` before falling back to `offlineGroupLabels`. When a provider conversion was claimed for the active operation, final validation requires a matching verified conversion record with matching `candidateId` (rejecting candidate swapping or silent fallback after a failed conversion with `INVALID_OUTPUT`), verifies exact `sectionsSnapshot` and `rootStatedTotalsSnapshot` integrity before granting `groupLabels`, re-reads fresh detached supplemental records from `prepareSupplementalStructuralEvidence(structuralSources)`, retains all conversion-time `mandatoryBlockingIssues` (association, subgroup structure, printed-total ownership, choice-rule, and blocking uncertainties) independently of mutable `extractionIssues`, and enforces all `mandatorySupplementalDependencies`. Deleting, downgrading to `"warning"`, or replacing mandatory blocking findings cannot suppress them; unchanged findings are deduplicated without inflation, and removed or altered issue targets are promoted to `candidate.id` (never restored as dangling entity references) with source-reference authorization verified. When a wrapper mutates `candidate.sections` or `candidate.statedTotals` after conversion, final validation strips unverified group, subgroup, altered section, and root `statedTotals`—even when no top-level printed total exists—emits blocking source-grounded `UNREADABLE_STRUCTURE` findings anchored to verified conversion evidence, lets `enforceObservations` restore only authoritatively observed totals, and re-runs `reconcile`, the 256 KiB byte-size limit, and canonical `ExamBlueprintCandidateSchema` parsing.
  - Module encapsulation prevents unsupported application-level trust assertion across the extraction integration boundary; it is not claimed as a general sandbox against arbitrary malicious JavaScript with unrestricted process access.
- **Conversion (`convertGeminiBlueprintResponse`)**: validates raw byte size, JSON syntax, strict Zod schema, hierarchy invariants (depth `<= 3`, no children/totals on leaves, no `marksText` on groups, valid policy fields), exact decimal mark conversion via `parseMarkUnits()` (rejecting invalid non-null mark strings with `INVALID_OUTPUT`, while leaving missing/invalid source marks `null` with `MISSING_MARKS` / `INVALID_MARKS`), verbatim excerpt membership on every cited alias, numeric consistency between every stated total's `marksText` and its verbatim `excerpt`, and fresh application-allocated UUIDs. Never copies past-paper prose into `guidance`, `cognitiveLevel`, or `difficulty`.
- **Verified group association and Level-2 subgroup ownership (`blueprint-associations.ts`)**:
  - **Separated label, descendant, and total ownership (Level 1)**: a top-level group receives a trusted `(groupId -> questionNumber)` binding **only** when (1) section ownership unambiguously matches an observed source section, (2) printed top-level label parses to a unique question number in both source and candidate sections, (3) native `labelEvidenceAlias` resolves to an authoritative segment where the scanner observed that question's label (plus consistent `labelExcerpt`, mandatory on shared segments), (4) the source exhibits observed child hierarchy, (5) in multi-question sections, every descendant alias resolves exclusively to that question's `descendantSegmentIds` (shared descendant segments never qualify regardless of separate printed-total segments or equal aggregate marks; single-question sections remain verifiable), and (6) all group and descendant aliases are native and contained within that question's span.
  - **Specific Level-2 subgroup structural verification (`PF062A-06`)**: `buildSourceStructureIndex` indexes each observed Level-2 alphabetic subpart (`SourceSubpartRecord`: `occurrences`, `labelSegmentIds`, `childSegmentIds`, `memberSegmentIds`, `hasObservedLevel3Children`, and per-subpart `totalOccurrences`) alongside per-question `segmentLevel2Owners` and `segmentLevel2ChildOwners`. Every non-supplemental proposed Level-2 subgroup requires a verified parent question, a unique parsed Level-2 label (`parseLevel2SubpartLabel`) matching a unique observed Level-2 subpart with `hasObservedLevel3Children === true`, label-anchored non-foreign subgroup aliases, and Level-3 child aliases belonging unambiguously to that specific subpart's `childSegmentIds` (monolithic segments shared by multiple Level-2 subgroups conservatively withhold verification). In mixed Level-2 hierarchies (e.g., subgroup `(a)` beside Level-2 leaf `(b)`), proposing a subgroup on leaf `(b)` or on an unverified/unlabeled subpart emits a targeted blocking `UNREADABLE_STRUCTURE` issue on that subgroup.
  - **Specific Level-2 subgroup printed-total ownership (`PF062A-05`)**: independently observed paper, section, and top-level group totals remain reserved for their verified owners. A native Level-2 subgroup `statedTotal` is accepted **only** when the subgroup itself is structurally verified and its own `SourceSubpartRecord.totalOccurrences` has an unreserved `${segId}::${marksHundredths}` occurrence (decremented per claim) within that subpart's span. Transferred or duplicated sibling totals (even under the same parent question, shared header segment, and equal calculated marks), parent totals reused on subgroups, and leaf allocations reused on subgroups are stripped with targeted blocking `UNREADABLE_STRUCTURE`. Distinct legitimate sibling totals (equal-valued or different-valued) and separate equal-valued parent and subgroup totals remain accepted cleanly.
  - **Explicit uncertainty for unverified groups**: every non-supplemental provider-proposed top-level group or Level-2 subgroup whose association cannot be verified receives a targeted blocking `UNREADABLE_STRUCTURE` issue even when no printed group total exists.
- **Manipulation resistance and independent validation**: both `createGeminiBlueprintExtractor` and `createExamBlueprintExtraction` recheck `prepareStructuralEvidence(structuralSources)` after dispatch and run `validateBlueprintCandidate` with post-conversion structural/total integrity enforcement, `enforceObservations(..., strictTopLevelGroups: true)`, independent `mandatoryBlockingIssues` and `mandatorySupplementalDependencies` enforcement, `reconcile`, final 256 KiB size check, and canonical `ExamBlueprintCandidateSchema` parsing. Any post-adapter mutation to `candidate.sections` invalidates trusted group labels, strips unverified group/subgroup totals regardless of top-level printed totals, emits blocking source-grounded review findings, and promotes affected mandatory issues and supplemental dependencies conservatively to `candidate.id`.
- **Unsupported, ambiguous, and unverified cases**: out-of-order top-level items, duplicate question claims, cross-question/cross-section alias conflicts, unverified group or subgroup assertions, and transferred/duplicated totals emit blocking `UNREADABLE_STRUCTURE` issues and strip unverified totals. Unsupported answering arrangements (`mode: "unsupported"` or independently observed unsupported clauses, including colon-continued qualifiers) leave `answeringPolicy` / `instructions` cleared with blocking `UNSUPPORTED_OPTIONAL_PATTERN`.
- **Verified integration capabilities vs. unverified semantic boundaries**: injected synthetic evaluation (`apps/api/tests/gemini-blueprint.test.ts`, corpus `E1`–`E11` plus `PF-06.2A-R1`/`R2`/`R3` regressions, adversarial/isolation tests, and native PDF/DOCX SQLite checks) verifies request/response contract enforcement, pre-dispatch admission, single-conversion operation lifecycle, private plan container isolation, alias containment, immutable supplemental snapshots, mandatory blocking-issue and dependency enforcement, post-conversion subgroup total/structure integrity, mark arithmetic, top-level and Level-2 subgroup association verification, cancellation, and independent observation invariants. It does **not** measure real Gemini accuracy. Semantic errors that do not violate an observed structural invariant—such as a plausible wrong leaf mark when no contradictory printed total exists, or omitting an unnumbered question in a total-free section—cannot be caught automatically and remain subject to mandatory educator review before blueprint confirmation.

### Remaining live integration requirements (`PF-06.2B`)

Live blueprint extraction is **not implemented or authorized** in `PF-06.2A` / `PF-06.2A-R1` / `PF-06.2A-R2` / `PF-06.2A-R3`. The offline `onUsage` callback is **not** durable settlement authority: an abort-ignoring transport that resolves after a caller's deadline or cancellation rejects with `PROVIDER_UNAVAILABLE`/`CANCELLED` without invoking `onUsage`. The shared SQLite v7 usage ledger currently admits only `"vision"` and `"exam-generation"` (`USAGE_OPERATION_KINDS`); blueprint extraction must **not** be disguised as either operation. Before any live Gemini pilot (`PF-06.2B`):

1. **Dedicated usage-ledger operation kind & migration (SQLite v8)**: add a distinct `"blueprint-extraction"` (or `"exam-blueprint-extraction"`) operation kind in `usage-ledger.ts` and `migrations.ts` with its own conditional CHECK constraints, single-in-flight exclusion index participating in the cross-operation durable transport interlock (`transport_state = 'active'`), and per-run cap/attempt limits.
2. **Separate single-use material-bound authorization**: create a dedicated `LiveBlueprintExtractionAuthorization` bound to `operationKind`, `modelId`, `thinkingLevel`, `maxOutputTokens`, `promptVersion: "blueprint-extract-prompt-v1"`, `responseSchemaVersion: "blueprint-extract-v1"`, `admitSupplementalEvidence`, single structural source `documentId`, authoritative structural evidence SHA-256 fingerprint, outbound request material SHA-256 fingerprint, `maxReservedMicroMyr`, and explicit synthetic-source attestation (`syntheticStructuralMaterialConfirmed: true`).
3. **Guarded Hydrogen SDK transport, late-completion accounting, & configuration gate**: separate feature flag (e.g., `PAPERFORGE_BLUEPRINT_GEMINI_LIVE_ENABLED`), explicit conservative expenditure guard reserving from verified model input ceiling + `maxOutputTokens: 4_096` inside `BEGIN IMMEDIATE` before dispatch, atomic `settleAttemptAndCompleteTransport`, independent durable late-completion reconciliation when a provider request finishes after caller cancellation or deadline expiry, and fail-closed diagnostics.
4. **Controlled synthetic live pilot**: execute separately authorized single-request synthetic pilot runs on verified fixtures (`E1`/`E5`/`E10`) with strict stop conditions before evaluating real-world provider accuracy.

## Evidence and errors

For quiz generation and slide outlining, call `resolveInstructionalContext(config.sourceReferences, local.repositories.sources)`. Pass that resolved context to the service. At deck generation, resolve the educator-authorized references for the confirmed outline and pass the context with the final theme. The exam workflows resolve their own selections. Use references from the existing source picker and repository. The service factories project the resolved context with `prepareEvidence` before dispatch and snapshot its admitted reference membership for independent validation.

Use the issued context object directly in the same backend process. The persisted resolver registers a detached private snapshot. Copied, serialized, fabricated, and modified contexts are rejected, including objects created by the generic `resolveSourceContext`. Resolve again when the selection changes. The adapter receives a separate passage projection, and changes to that projection cannot expand citation permission.

The [passage packer](../architecture/decisions/0012-source-understanding.md#retrieval-for-generation) shares a text budget across selected sources and sections. Legacy text, structured equations, tables, charts, figures and AI readings are eligible. Optional interpretations, auxiliary material, binary assets and overview summaries stay out. Each alias resolves to the exact original IDs behind the admitted text. The compatible blueprint extractor separately enables the bounded supplemental evidence policy for scanned papers.

Pass `{ signal }` as `ServiceCallOptions`. The operation captures the signal at entry and supplies a separate options object to the adapter. Cancellation is cooperative. An adapter that ignores the signal can delay completion, and the operation checks the original signal when it returns. The boundaries use `INVALID_INPUT` for invalid requests, `SOURCE_UNUSABLE` for unresolved or unsupported evidence, `INVALID_OUTPUT` for rejected drafts, `CANCELLED` for cooperative aborts, and `INTERNAL_ERROR` for unexpected backend failures. Keep raw error causes private.

## Available operations

`POST /api/v1/exams/generate` takes `instructionalReferences` and exactly one of `blueprintId` or `plan`.
Without a past paper, send an educator-authored `ExamBlueprint` as `plan` with `structuralSourceReferences: []` (64 KiB for fields other than the instructional selection, 512 KiB total).
Mock and OpenAI-compatible generation support plans. The latter accepts up to 64 questions. Live Gemini requires a confirmed blueprint.
Plan-based exams retain instructional citations without blueprint links. Generation and request replay report the provider, while later library reads show `unknown`.

| Backend export                                                         | Operation and return                                                                                                                  | Validation and persistence                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMockExamGeneration()` in `services/ai/mock-exam.ts`             | `generateExam({ blueprint, instructionalSources }, options?)` → `ExamAssessment`                                                      | Use `createExamDraftGenerator(local.repositories, mock?)` to validate the confirmed blueprint, enforce provenance and conformity, and perform one atomic `assessments.create`. A successful insert completes the operation.                                                                   |
| `createMockExamGeneration()`                                           | `regenerateExamLeaf({ assessment, targetQuestionId, blueprint?, instructionalSources, instruction? }, options?)` → `ExamLeafQuestion` | Use `createExamDraftRegenerator(local.repositories.sources, leafAdapter?)` for independent validation and selective replacement. Returns an unsaved revised `ExamAssessment`. Use `createMockExamLeafRegeneration()` for the narrow adapter.                                                  |
| `createQuizGeneration(adapter?)` in `services/ai/quiz-generation.ts`   | `generateQuiz({ config, instructionalSources }, options?)` → `QuizAssessment`                                                         | Checks the canonical schema, requested kind distribution, marks, cognitive levels, and citations. The default mock follows advisory difficulty and alternates exact and model-answer short answers. Returns an unsaved quiz. Limits are 64 questions and 256 KiB of content before citations. |
| `createSlideGeneration(adapter?)` in `services/ai/slide-generation.ts` | `generateSlideOutline({ config, instructionalSources }, options?)` → `SlideOutline`                                                   | Checks the schema, exact count when requested, and citations. Automatic uses the source material to choose the length. Returns one unsaved outline of up to 100 slides and 8 MiB.                                                                                                             |
| `createSlideGeneration(adapter?)`                                      | `generateSlideDeck({ outline, theme, instructionalSources, otherSlides? }, options?)` → `SlideDeck`                                   | Checks schema, outline associations, order, explicit layouts, requested theme, and citations. Returns an unsaved batch of up to 12 slides and 1 MiB. The browser assembles the batches in outline order.                                                                                      |

The exam workflows allow 512 KiB of content before citations. Both quiz and exam drafts allow 8 MiB total after citation expansion. The exam mock accepts `explain` (default), `summarize`, and `quote` for regeneration. If you omit the blueprint, the canonical replacement utility still preserves target ID, position, slot association, and marks and validates the complete assessment. A supplied blueprint enables the conformity check and identifies structural sources to exclude. Unchanged questions retain their original citations.

Inject an `ExamLeafRegenerationAdapter` (from `services/ai/exam-generation-rules.ts`) at the regeneration workflow. The task contains the target ID, optional blueprint slot, marks, rubric mode, applicable cognitive and difficulty levels, the explicit instruction, and admitted evidence. The original assessment and blueprint prose stay inside orchestration. The workflow verifies the revised exam and adds current group and leaf citations to its root citations. It keeps existing root citations because the canonical format cannot distinguish aggregate references from independent assessment-level evidence. Deduplication uses case-insensitive document and segment IDs.

The quiz mock chooses complete answer words from the original native passage. It shows a bounded excerpt for context and preserves familiar internal punctuation such as in `co-operate` and `3.14`. The canonical matching policy still governs case and whitespace.

## Backend examples

These imports are relative to a consumer under `apps/api/src/modules/<module>/`. The examples take an existing `openLocalPersistence(...).repositories` object and educator inputs as parameters.

```ts
import type {
  QuizGenerationConfig,
  SlideGenerationConfig,
  SlideOutline,
  SlideThemeId,
  SourceReference,
} from "@paperforge/shared";
import type { createRepositories } from "../../infrastructure/database/repositories.js";
import { resolveInstructionalContext } from "../../services/ai/evidence.js";
import { createQuizGeneration } from "../../services/ai/quiz-generation.js";
import { createSlideGeneration } from "../../services/ai/slide-generation.js";

type Repositories = ReturnType<typeof createRepositories>;

export function composeQuizAuthoring(repositories: Repositories) {
  const quiz = createQuizGeneration();
  return (config: QuizGenerationConfig, signal?: AbortSignal) =>
    quiz.generateQuiz(
      {
        config,
        instructionalSources: resolveInstructionalContext(
          config.sourceReferences,
          repositories.sources,
        ),
      },
      signal ? { signal } : undefined,
    );
}

export function composeSlideAuthoring(repositories: Repositories) {
  const slides = createSlideGeneration();
  return {
    outline: (config: SlideGenerationConfig) =>
      slides.generateSlideOutline({
        config,
        instructionalSources: resolveInstructionalContext(
          config.sourceReferences,
          repositories.sources,
        ),
      }),
    deck: (outline: SlideOutline, theme: SlideThemeId, authorized: readonly SourceReference[]) =>
      slides.generateSlideDeck({
        outline,
        theme,
        instructionalSources: resolveInstructionalContext(authorized, repositories.sources),
      }),
  };
}
```

Inside the exam module, regeneration can be composed with the same repositories.

```ts
import type { ExamAssessment, ExamBlueprint, SourceReference } from "@paperforge/shared";
import { createExamDraftRegenerator } from "./regenerate-exam-draft.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";

export function reviseForReview(
  sources: InstructionalSourceReader,
  assessment: ExamAssessment,
  blueprint: ExamBlueprint,
  targetQuestionId: string,
  instructionalReferences: readonly SourceReference[],
) {
  return createExamDraftRegenerator(sources)({
    assessment,
    blueprint,
    targetQuestionId,
    instructionalReferences,
    instruction: "summarize",
  });
}
```

### Visuals in reviewed slide outlines

The OpenAI-compatible model and an explicitly supplied Gemini slide transport use the same planner and writer. Gemini requires a matching funded or free-tier mode and consent to send text. Gemini receives a neutral title when the deck or a source label matches a selected file name, including cleaned and numbered variants. The saved deck retains its title. The mock stays offline. Each part of a long outline gets its own numbered figure list. Only an image linked to a cited passage can be selected. The model receives a short reading and local numbers, never asset IDs or image bytes.

The writer receives the approved suggestion with the slide's allowed passages. It writes an explanation that can stand alone. PaperForge resolves figures, checks complete code lines with their original indentation and matches complete formulas. It checks table headers against cited or approved wording. Structured cells must match their row and column. In prose a measurement needs an unambiguous nearby row label and matching units. Explicit steps take precedence over incidental mentions when checking diagrams. Conflicting orders leave the slide as text. The shared layout checks fit and equation support. A generated table allows 1,100 characters including headers.

One correction can use the remaining body retry for failed visuals alone. Funded Gemini allows one dispatch per action and skips this correction. An invalid visual leaves the slide text intact. The studio identifies omitted visuals by comparing the saved slides with their approved outline IDs. Review the meaning of the labels, links and comparisons against the source before teaching.

Module 2 owns quiz authoring and the decision to save reviewed drafts. Module 4 owns outline confirmation, authorization for the deck's sources, slide customization, and export. Module 3 receives canonical educational material through the established handoff. Use `assessments.create` for fresh assessment drafts and `assessments.save` for authorized edits. Quiz question regeneration, slide regeneration and section regeneration remain deferred.
