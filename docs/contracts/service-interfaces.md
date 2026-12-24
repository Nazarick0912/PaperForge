# Backend Core Service Interfaces & Deterministic Fixtures (`PF-02.7`)

> **Status**: Implemented in `@paperforge/api` (`PF-02.7-C`) and independently technically accepted (`PF-02.7-D` initially returned `REQUEST CORRECTIONS` for `OBS-P02-019`–`OBS-P02-021`; corrected in `PF-02.7-R1`; independently verified and accepted in `PF-02.7-R1-V` as `ACCEPT`, with `OBS-P02-019`, `OBS-P02-020`, and `OBS-P02-021` independently closed; accepted quality baseline: `1,102` passing tests across `27` files and `105` exact public `@paperforge/shared` runtime exports). Individual module-owner review for Modules 2–4 remains pending. This milestone establishes backend-local TypeScript service interfaces, `ServiceError`, the pure `resolveSourceContext` helper, and the deterministic `createServiceFixtures()` factory. It does **not** implement document parsers (Phase 04), operational `AI_PROVIDER=mock` or Gemini adapters (Phase 05), SQLite persistence (Phase 03), HTTP routes/DTOs, export engines, or the unified `AssessmentSchema` union (`PF-02.8`).

## 1. Ownership, Placement & Dependency Direction

Backend service contracts live strictly inside `@paperforge/api` (`apps/api/src/services/`) rather than `@paperforge/shared`, keeping the shared package browser-safe and preserving its exact `105`-export public runtime inventory (`+0` additions):

```text
apps/api/src/modules/{exam,quiz,slides}/*  (Feature modules)
    -> apps/api/src/services/*             (Backend-local service contracts & helpers)
    -> "@paperforge/shared"                (Canonical educational Zod contracts & utilities)
```

| File                                       | Responsibility                                                                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/services/errors.ts`          | `ServiceCallOptions`, `ServiceErrorCode`, `ServiceErrorOptions`, `ServiceError`                                               |
| `apps/api/src/services/source-context.ts`  | Metadata-only projection types & pure `resolveSourceContext` helper                                                           |
| `apps/api/src/services/documents/index.ts` | `DocumentExtractionInput`, `DocumentExtractor`                                                                                |
| `apps/api/src/services/ai/index.ts`        | `ExamBlueprintExtractor`, `ExamGenerationService`, `QuizGenerationService`, `SlideGenerationService` & input types            |
| `apps/api/src/services/fixtures/index.ts`  | `SERVICE_FIXTURE_IDS`, `ServiceFixturePack`, `createServiceFixtures()` (explicit import path; not eagerly loaded by `app.ts`) |
| `apps/api/src/services/index.ts`           | Backend-local barrel for service types, `ServiceError`, and `resolveSourceContext`                                            |

## 2. Service Interfaces (5 Interfaces, 10 Asynchronous Operations)

All ten operations are asynchronous, accept optional `options?: ServiceCallOptions`, return Promises of canonical `@paperforge/shared` outputs, and treat caller-owned inputs as read-only (future concrete adapters must not mutate caller-owned domain objects, bytes, or `SourceContext`).

| Interface                | Operation                   | Input Type                    | Output Type                       | Consumer                    | Implementation Phase      |
| ------------------------ | --------------------------- | ----------------------------- | --------------------------------- | --------------------------- | ------------------------- |
| `DocumentExtractor`      | `extract`                   | `DocumentExtractionInput`     | `Promise<SourceDocument>`         | Shared ingestion (M1/M2/M4) | Phase 04 (`DEC-002`)      |
| `ExamBlueprintExtractor` | `extractBlueprintCandidate` | `ExtractExamBlueprintInput`   | `Promise<ExamBlueprintCandidate>` | Module 1                    | Phase 05 / M1 (`DEC-004`) |
| `ExamGenerationService`  | `generateExam`              | `GenerateExamInput`           | `Promise<ExamAssessment>`         | Module 1                    | Phase 05 (`DEC-003`)      |
| `ExamGenerationService`  | `regenerateExamLeaf`        | `RegenerateExamLeafInput`     | `Promise<ExamLeafQuestion>`       | Module 1                    | Phase 05 (`DEC-003`)      |
| `QuizGenerationService`  | `generateQuiz`              | `GenerateQuizInput`           | `Promise<QuizAssessment>`         | Module 2                    | Phase 05 (`DEC-003`)      |
| `QuizGenerationService`  | `regenerateQuizQuestion`    | `RegenerateQuizQuestionInput` | `Promise<QuizQuestion>`           | Module 2                    | Phase 05 (`DEC-003`)      |
| `SlideGenerationService` | `generateSlideOutline`      | `GenerateSlideOutlineInput`   | `Promise<SlideOutline>`           | Module 4                    | Phase 05 (`DEC-003`)      |
| `SlideGenerationService` | `generateSlideDeck`         | `GenerateSlideDeckInput`      | `Promise<SlideDeck>`              | Module 4                    | Phase 05 (`DEC-003`)      |
| `SlideGenerationService` | `regenerateSlide`           | `RegenerateSlideInput`        | `Promise<Slide>`                  | Module 4                    | Phase 05 (`DEC-003`)      |
| `SlideGenerationService` | `regenerateSlideSection`    | `RegenerateSlideSectionInput` | `Promise<SlideSection>`           | Module 4                    | Phase 05 (`DEC-003`)      |

### Key Interface Contracts

- **`DocumentExtractor`**: Accepts `{ fileName: string; format: SourceDocumentFormat; content: Uint8Array }` (Node `Buffer` compatible; no filesystem path or storage metadata). `fileName` is untrusted display metadata, never a trusted path or storage key. Future hybrid-ingestion adapters (`DEC-002` / [ADR-0009](../architecture/decisions/0009-hybrid-document-ingestion-contracts.md)) preserve caller-owned bytes without mutation, mint fresh mutually disjoint UUID v4 identities for the document snapshot, every segment, and any optional `ingestion` records per extraction run, validate results (including deterministic compatibility text projections) against `SourceDocumentSchema`, preserve truthful `"native"` vs `"ai"` attribution (never emitting mock-derived observations as canonical source evidence), explicitly classify material extraction loss into `extractionLosses` alongside compatible canonical warnings (preserving verbatim native text), resolve actual OOXML package relationships to isolate PPTX speaker notes and conservatively classified DOCX floating text boxes into `auxiliaryContent` or `unresolvedVisuals`, verify genuine mathematical content rather than empty markup, omit unverified provenance instead of fabricating it, and return `"ready"`, `"partial"`, and `"unusable"` `SourceDocument` objects normally. Callers enforce upload size/MIME limits before buffering bytes. This interface intentionally does not write physical visual asset files; `PF-04.3`–`PF-04.5` operational ingestion orchestration will define a backend-private asset-byte staging/transfer boundary alongside validated snapshots.
- **`ExamBlueprintExtractor`**: Separate from `ExamGenerationService` so `DEC-004` can be implemented heuristically, via AI, or as a hybrid. Consumes `structuralSources: SourceContext` (past-year papers, distinct from instructional sources) and optional `guidance?: string`. Never auto-promotes `ExamBlueprintCandidate` into `ExamBlueprint`.
- **`ExamGenerationService`**: `generateExam` takes `{ blueprint: ExamBlueprint; instructionalSources: SourceContext }`. `regenerateExamLeaf` takes `{ assessment, targetQuestionId, blueprint?, instructionalSources, instruction? }` so target identity stays anchored to the parent assessment and intentionally edited drafts can omit `blueprint`.
- **`QuizGenerationService`**: `generateQuiz` takes `{ config: QuizGenerationConfig; instructionalSources: SourceContext }` (reusing the effective 100-hundredths one-mark default when `config.defaultMarksHundredths` is omitted). `regenerateQuizQuestion` takes `{ assessment, targetQuestionId, config?, instructionalSources, instruction? }`. Authoring-only — no student delivery or grading operations.
- **`SlideGenerationService`**: Stage 1 (`generateSlideOutline`) consumes `{ config: SlideGenerationConfig; instructionalSources }` with advisory preferences. Stage 2 (`generateSlideDeck`) consumes `{ outline: SlideOutline; theme: SlideThemeId; instructionalSources }` — keeping final `theme` explicitly separate from `SlideOutline`. `regenerateSlide` and `regenerateSlideSection` take `{ deck, targetSlideId | targetSectionId, outline?, instructionalSources, instruction? }`.

## 3. `ServiceError` & Cooperative Cancellation Boundary

Implemented in `apps/api/src/services/errors.ts`:

- **`ServiceCallOptions`**: `{ readonly signal?: AbortSignal }`. Establishes a cooperative cancellation signature boundary only; actual cancellation propagation, timeout budgets, and retry policies belong to future Phase 04/05 adapters and callers (no timers or retries exist in `PF-02.7`).
- **`ServiceError extends Error`**: Preserves `name = "ServiceError"`, `code: ServiceErrorCode`, `message`, `retryable: boolean` (default `false`; advisory only, never automatic retry authorization), and optional `cause` via standard `Error` options. Carries **no** HTTP status property, logging side effects, or automatic serialization.

| `ServiceErrorCode`     | Intended Classification (Future Adapters & Orchestration)                                           |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| `INVALID_INPUT`        | Invalid domain input, corrupt supported-format bytes, invalid target ID, or unmet precondition      |
| `SOURCE_UNUSABLE`      | Required source context cannot be resolved or is ineligible (`"unusable"`, missing doc/segment)     |
| `UNSUPPORTED_FORMAT`   | Input format is not among supported formats (`pdf`, `docx`, `pptx`)                                 |
| `INVALID_OUTPUT`       | Extractor or AI output failed Zod schema parsing, conformity, provenance, or replacement validation |
| `PROVIDER_UNAVAILABLE` | Temporary upstream AI/extraction dependency failure, rate limit, or I/O outage                      |
| `CANCELLED`            | Caller abort (`AbortSignal`) or deadline exceeded                                                   |
| `INTERNAL_ERROR`       | Unexpected internal service failure                                                                 |

**Normal domain outcomes vs. errors**: A corrupt PDF is `INVALID_INPUT` (not automatically `UNSUPPORTED_FORMAT`); an image-only PDF processed cleanly without usable text returns a valid `"unusable"` `SourceDocument` (not a thrown error); a valid `ExamBlueprintCandidate` containing `extractionIssues` returns normally.

**Sanitization boundary**: Underlying `cause` values may hold sensitive diagnostics. Future HTTP handlers and loggers must sanitize errors and never automatically serialize or log provider credentials, raw provider error payloads, source document text, full prompts, or internal storage paths. Existing `ApiErrorResponseSchema` and `apps/api/src/middleware/errors.ts` remain unchanged in `PF-02.7`.

## 4. Pure `resolveSourceContext` Helper

Implemented in `apps/api/src/services/source-context.ts`:

```ts
resolveSourceContext(
  requestedReferences: readonly SourceReference[],
  availableDocuments: readonly SourceDocument[],
): SourceContextResolutionResult
```

Pure, synchronous, deterministic, I/O-free, and non-mutating.

### Metadata-Only Projection, Selected Structured Evidence (`PF42-D04`), & Data Minimization

- `ResolvedSourceDocumentMetadata` exposes **only** `{ id, fileName, format, status }` with `status` narrowed to `"ready" | "partial"` (explicitly constructed, never spread from the source snapshot).
- `ResolvedSourceEntry` exposes `{ document, selectedSegments, selectionScope, warnings, structuredContext? }` with cloned segments and warnings. No full `SourceDocument` object, unselected segments, or hidden snapshot references are returned.
- **Legacy compatibility**: When the underlying `SourceDocument` omits `ingestion`, `ResolvedSourceEntry` omits `structuredContext` completely, preserving exact prior output shape and semantics.
- **Enriched structured context (`PF42-D04`)**: When `document.ingestion` is present, `structuredContext` (`SelectedSourceStructuredContext`) exposes only:
  1. `version` (`1`),
  2. `segmentEvidence` (`readonly SelectedSourceSegmentEvidence[]`): cloned structured evidence strictly for `selectedSegments` in canonical order, retaining observation `uncertainty`, `limitations`, and `extractionLosses` while physically removing optional `interpretation` at both the TypeScript type and runtime levels, and
  3. `visualAssets` (`readonly SourceVisualAsset[]`): cloned visual asset descriptors directly referenced by selected `segmentEvidence[*].visualAssetIds`, plus transitively required ancestor assets along `derivedFrom.assetId` in canonical snapshot order.
- **Extraction-loss visibility for legacy consumers (`OBS-P04-001`)**: Whenever any segment evidence records material `extractionLosses` (including native plain text), `SourceDocumentSchema` enforces `status: "partial"` and a compatible canonical warning, so existing text-only `SourceContext` consumers always observe `hasPartialSources: true`, `entry.warnings`, and exact verbatim native `selectedSegments[*].text`.
- **Metadata trust boundary (`OBS-P04-005`)**: `selectedSegments[*].text` carries compatibility educational text, **not** an authenticated metadata encoding; native text is preserved verbatim even if it resembles projection headers, and AI-recovered text may contain marker-like lines after `[TEXT]`. Phase 05 generation services and prompt builders must read `structuredContext.segmentEvidence[*].origin`, `uncertainty`, `extractionLosses`, and `provenance` whenever extraction attribution affects generation policy rather than parsing `selectedSegments[*].text`.
- **Strict exclusions from `structuredContext` (`OBS-P04-006`)**: Unselected segment evidence, unrelated document assets, unreferenced sibling derived assets, `auxiliaryContent` (including PPTX speaker notes and conservatively classified DOCX floating text boxes), `unresolvedVisuals`, and optional `interpretation` are never included in default generation context. Document-level `warnings` continue to follow the established policy on `entry.warnings`.
- **Asset authorization boundary**: Including a `SourceVisualAsset` descriptor in `SourceContext` does **not** automatically authorize reading or transmitting raw image bytes. A selected segment may reference a `rendered-page` asset that visually contains unselected content on the same page; descriptor-level filtering reduces accidental disclosure but does not guarantee image-content confidentiality. Future asset retrieval and multimodal AI authorization belong to `PF-04.4` and Phase 05.
- Warnings remain separate diagnostic metadata; future adapters must not automatically inject warning messages into provider prompts. Projection reduces accidental exposure of unselected content and is not a complete security sandbox.

### Validation Order, Eligibility & Selection Rules

1. **Top-level arrays**: Rejects non-array `requestedReferences` (`INVALID_REFERENCE`), empty `requestedReferences` (`EMPTY_REFERENCES`), and non-array `availableDocuments` (`INVALID_DOCUMENT`).
2. **Individual reference validation**: Validates each element via `SourceReferenceSchema.safeParse` (`INVALID_REFERENCE`, allowing deliberate deduplication rather than rejecting duplicates up front via `SourceReferenceListSchema`).
3. **Complete snapshot validation**: Validates every supplied element in `availableDocuments` via `SourceDocumentSchema.safeParse` (`INVALID_DOCUMENT`), including unrequested documents.
4. **Duplicate document detection**: Rejects case-insensitive duplicate `availableDocuments[*].id` (`DUPLICATE_DOCUMENT_ID`). Stops before Step 5 whenever Steps 1–4 report any issue so resolution never runs on malformed or ambiguously duplicated inputs.
5. **Exhaustive individual reference resolution (before consolidation)**: Checks every valid requested reference in order using case-insensitive UUID comparison with deterministic priority:
   1. Missing document -> `MISSING_SOURCE_DOCUMENT`
   2. Requested `"unusable"` document -> `UNUSABLE_SOURCE_DOCUMENT` (explicitly rejected even though `sourceReferenceResolves` permits document-level traceability to `"unusable"` snapshots; takes priority over `MISSING_SOURCE_SEGMENT` when a `segmentId` is also supplied)
   3. Missing segment (`!sourceReferenceResolves(ref, doc)`) -> `MISSING_SOURCE_SEGMENT`
      Unrequested valid `"unusable"` or `"partial"` documents do not cause failure or affect `hasPartialSources`.
6. **Deduplication & deterministic consolidation**:
   - Deduplicates `requestedReferences` by `(lowercase documentId, lowercase segmentId | document-scope)` in first-occurrence order using canonical snapshot UUID spelling; omits `segmentId` on returned document-level references (normalizing omitted and explicit `undefined` identically).
   - Preserves distinct document-level and segment-level entries in `requestedReferences` when both coexist for one document, while consolidating `selectionScope` to `"document"` (all segments once in canonical document order).
   - Orders `sources` by first requested document occurrence, `selectedSegments` in canonical `document.segments` order (supporting locator-less segments), and `warnings` in canonical snapshot order (preserving all warnings even on segment-only selection).
   - Sets `hasPartialSources` to `true` iff at least one selected source has `status === "partial"`.
   - Returns `{ ok: false, issues }` with zero partial context on any failure; returns cloned objects isolated from caller-owned inputs on success.

## 5. Validation Responsibility Split & Mandatory Future Provenance Verification

Future application orchestration (not yet implemented) must enforce this exact layered boundary:

```text
Validate domain inputs
    -> Resolve permitted sources (resolveSourceContext)
    -> Verify target ID & entity kind if regenerating
    -> Invoke future service adapter
    -> Parse untrusted output with exact @paperforge/shared schema
    -> Verify permitted generated provenance (mandatory)
    -> Apply conformity (check*Conformity + deck.theme === input.theme) or replace*
    -> Persist only after success
```

- **Adapter schema parse (mandatory per operation)**: `extract` -> `SourceDocumentSchema`; `extractBlueprintCandidate` -> `ExamBlueprintCandidateSchema`; `generateExam` -> `ExamAssessmentSchema`; `regenerateExamLeaf` -> `ExamLeafQuestionSchema`; `generateQuiz` -> `QuizAssessmentSchema`; `regenerateQuizQuestion` -> `QuizQuestionSchema`; `generateSlideOutline` -> `SlideOutlineSchema`; `generateSlideDeck` -> `SlideDeckSchema`; `regenerateSlide` -> `SlideSchema`; `regenerateSlideSection` -> `SlideSectionSchema`.
- **Instructional evidence**. The persisted resolver attests the original scope. Only its narrowing projection may issue packed contexts. A passage alias expands to exact admitted IDs. Compact table, equation, figure and scan text can support citations. Prompts label AI readings and exclude interpretation, auxiliary content and generated summaries. A scoped readiness gap requires confirmation. Benign notes do not.
- **Generation transport**. Quiz and exam creation accept up to 512 KiB including scope references. Exam capabilities also accepts POST with the generation intent header for large scopes. Field limits still apply. The optional `X-PaperForge-Coverage` response header on generation and outline requests contains JSON pairs of covered and selected section counts in source order. Coverage describes the prompt. Generated items may cite fewer sections. Compatible exams and quizzes can attempt one repair when a targeted source goes uncited and the question count allows full coverage. An invalid compatible slide outline or deck gets one retry. Attempts share a deadline of at most 305 seconds. The Gemini exam pilot still allows one dispatch.
- **Draft size**. The quiz and exam content ceilings remain 256 and 512 KiB respectively. Expanded citations count toward a separate 8 MiB total draft limit. Operator exam authorization files allow 1 MiB so a 512 KiB request’s selection fits alongside its authorization metadata.
- **Slide plans**. Optional `passageSlices` on an outline slide identify the exact chunks behind its citations. The API resolves ordinals and prefix lengths against the selected, owned source. The plan carries no passage text.
- **Source derivation**: Quiz and Stage 1 slide orchestration derive `SourceContext` from `config.sourceReferences`; exam orchestration keeps structural past-paper sources distinct from instructional sources; Stage 2 slide and regeneration orchestration establish permitted sources from the confirmed authoring workflow.
- **Mandatory permitted-provenance validation (deferred to orchestration)**: Future generation orchestration **must** verify generated `SourceReference` values case-insensitively against the authorized `SourceContext` (structural context for blueprint extraction; instructional context for generation/regeneration):
  - Document IDs must identify an authorized `SourceContext` entry; segment IDs must identify one of its `selectedSegments`.
  - Unselected segments and fabricated UUIDs are forbidden.
  - Document-level generated references are forbidden when only `selectionScope: "segments"` was authorized (allowed when `selectionScope: "document"`).
  - Empty provenance arrays remain allowed wherever the canonical schema allows them unless a future workflow tightens that rule.
  - Selective regeneration validates newly generated references against the regeneration context without retroactively rejecting unrelated pre-existing references in untouched siblings.
  - This check proves permitted source attribution only — **never** factual accuracy or pedagogical grounding.

## 6. Deterministic Backend Fixture Factory

Implemented in `apps/api/src/services/fixtures/index.ts` (explicitly imported when needed; zero Vitest dependency; never exported through `@paperforge/shared` or wired into `app.ts` in `PF-02.7`):

- **`createServiceFixtures(): ServiceFixturePack`** allocates fresh, mutation-isolated, deterministic object graphs on every invocation (no singletons, random UUIDs, or timestamps) around the synthetic demonstration topic **"Introduction to Data Structures — Stacks, Queues and Trees"** (not genuine university materials).
- Contains **15 primary domain objects** (`sources`: `instructional`, `partialPastPaper`, `unusableScan`; `exam`: `candidate`, `blueprint`, `assessment` [20 marks = `2000` hundredths], `replacementLeaf`; `quiz`: `config` [omitted default = `100` hundredths/item], `assessment` [2 marks = `200` hundredths], `replacementQuestion`; `slides`: `config`, `outline`, `deck` [`"16:9"`, `"academic-clean"`, 2 sections, 4 slides], `replacementSlide`, `replacementSection` [2 slides]).
- Every object passes its `@paperforge/shared` Zod schema, conformity utilities (`checkExamBlueprintConformity`, `checkQuizGenerationConformity`, `checkSlideOutlineConformity`), and deterministic replacement utilities (`replaceExamLeafQuestion`, `replaceQuizQuestion`, `replaceSlide`, `replaceSlideSection`).
- Shared test-only fixtures under `packages/shared/tests/fixtures/` remain untouched and isolated from production API code.

## 7. Concrete Examples

```ts
import { createServiceFixtures, SERVICE_FIXTURE_IDS } from "../src/services/fixtures/index.js";
import { resolveSourceContext, ServiceError } from "../src/services/index.js";

// 1. Consuming a fresh isolated fixture pack
const pack = createServiceFixtures();

// 2. Resolving an entire instructional document
const docResult = resolveSourceContext(
  [{ documentId: pack.sources.instructional.id }],
  [pack.sources.instructional],
);
// -> { ok: true, context: { hasPartialSources: false, sources: [{ selectionScope: "document", ... }] } }

// 3. Resolving selected segments only (unselected segments excluded from projection)
const segResult = resolveSourceContext(
  [
    {
      documentId: pack.sources.instructional.id,
      segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
    },
  ],
  [pack.sources.instructional],
);
// -> { ok: true, context: { sources: [{ selectionScope: "segments", selectedSegments: [seg2] }] } }

// 4. Rejecting an invalid segment despite a valid document-level reference
const invalidMixed = resolveSourceContext(
  [
    { documentId: pack.sources.instructional.id },
    {
      documentId: pack.sources.instructional.id,
      segmentId: "f0888888-000e-4e88-8e88-0000000000ee",
    },
  ],
  [pack.sources.instructional],
);
// -> { ok: false, issues: [{ code: "MISSING_SOURCE_SEGMENT", path: "requestedReferences[1].segmentId", ... }] }

// 5. Rejecting a requested unusable source document
const unusableResult = resolveSourceContext(
  [{ documentId: pack.sources.unusableScan.id }],
  [pack.sources.unusableScan],
);
// -> { ok: false, issues: [{ code: "UNUSABLE_SOURCE_DOCUMENT", path: "requestedReferences[0].documentId", ... }] }

// 6. Handling a ServiceError without leaking raw upstream causes
function handleServiceFailure(error: unknown): { code: string; retryable: boolean } {
  if (error instanceof ServiceError) {
    return { code: error.code, retryable: error.retryable };
  }
  return { code: "INTERNAL_ERROR", retryable: false };
}
```

## 8. Future DI Direction & Explicitly Deferred Scope

- **Future dependency injection**: Plain function-parameter / options-object injection mirroring `createApp()` and `createHealthRoutes()` — passing only the narrow interfaces each module consumes (`ExamBlueprintExtractor` + `ExamGenerationService` to Module 1; `QuizGenerationService` to Module 2; `SlideGenerationService` to Module 4; `DocumentExtractor` to shared ingestion; zero AI/extraction interfaces to Module 3). No DI containers, service locators, or global mutable registries.
- **Deferred out of `PF-02.7`**:
  - `PF-02.8`: Canonical `AssessmentSchema` union (`ExamAssessment | QuizAssessment`), cross-contract integration, export review, and Phase 02 module-owner sign-off.
  - Phase 03 (`DEC-001`, `OBS-001`): SQLite repositories, `.data/` private storage, raw-file retention, and transactional persistence.
  - Phase 04 (`DEC-002`): Binary upload endpoints, MIME/size guards, and concrete PDF/DOCX/PPTX parsers.
  - Phase 05 (`DEC-003`): Operational `AI_PROVIDER=mock`, prompt builders, controlled Gemini free-tier evaluation, timeouts, retries, and complete generated-provenance traversal enforcement.
  - Feature milestones (`DEC-004`–`DEC-007`): Module HTTP DTOs/endpoints (`/api/v1/{exams,quizzes,assessments,slides}`), PDF/Moodle XML/PPTX export adapters, and frontend workflows.
