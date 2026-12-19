# PaperForge Phase 02 Team Handover & Module Readiness Guide

> All eight Phase 02 milestones were technically accepted (1,124 tests across 29 files and 106 shared runtime exports). [PR #2](https://github.com/Nazarick0912/PaperForge/pull/2) merged Phase 02 into `main` at `2e21e24`, and [CI run 46444407313](https://github.com/Nazarick0912/PaperForge/actions/runs/46444407313) passed on Windows and Ubuntu. Individual Module 2–4 owner ratification remains unverified.

This guide is the central practical entry point for all four CAT304 developers and their AI coding assistants transitioning from the Phase 02 domain-contract foundation into parallel module UI work and Phases 03–05 shared backend infrastructure.

---

## 1. Status & Scope Summary

### What Is Delivered vs. Planned

| Layer / Milestone                                               | Status                                                                                                | What Actually Exists                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Phase 01 Foundation** (`67c5c8e` / `4598b66`)                 | **Accepted & merged on `main`**                                                                       | React + Vite shell, dashboard, `/exam`, `/quiz`, `/editor`, `/slides` placeholders, browser `fetch` API client, Hono backend (`127.0.0.1:3000`), Zod env validation, `GET /api/v1/health`, dev-only `POST /api/v1/dev/echo`, compiled integrated `pnpm start`, ESLint boundaries, `pnpm check`, hosted Windows/Ubuntu CI ([run `45856446203`](https://github.com/Nazarick0912/PaperForge/actions/runs/45856446203)).                                                     |
| **Phase 02 Contracts (`PF-02.1`–`PF-02.7`)**                    | **Technically accepted and merged** _(Module 2–4 owner review pending)_                               | [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md), compiled `@paperforge/shared` Zod schemas & deterministic utilities for `SourceDocument`, `PortableContent`, assessment foundation, exam, quiz, and slide domains, plus backend-local service interfaces, `ServiceError`, `resolveSourceContext`, and isolated `createServiceFixtures()`.                                                                                                 |
| **Phase 02 Integration (`PF-02.8`)**                            | **Technically accepted (`PF-02.8-R1-V`; `OBS-P02-022`–`024` closed; module-owner review pending)**    | Canonical `AssessmentSchema` (`ExamAssessment \| QuizAssessment`) and `Assessment` type in `@paperforge/shared` (`106` runtime exports), shared union (`15` tests) & backend cross-layer contract integration tests (`7` tests; `1,124` total tests across `29` files), this handover guide, consolidated export-readiness review, and synchronized repository docs (`PF-02.8-D` returned `REQUEST CORRECTIONS`, addressed in `PF-02.8-R1`, accepted in `PF-02.8-R1-V`). |
| **Phase 03 Persistence**                                        | **Implemented on [PR #3](https://github.com/Nazarick0912/PaperForge/pull/3); acceptance in progress** | Shared SQLite repositories, transactional migrations, and private storage. See [ADR-0008](../architecture/decisions/0008-local-persistence.md).                                                                                                                                                                                                                                                                                                                          |
| **Phase 04 Shared Ingestion Contracts (`PF-04.2-B` + `R1`)**    | **Implemented — independent re-verification (`PF-04.2-R1-V`) & Module 2–4 owner review pending**      | Approved `DEC-002` hybrid ingestion scope ([ADR-0009](../architecture/decisions/0009-hybrid-document-ingestion-contracts.md)) and `PF42-D01`–`PF42-D06`: optional `SourceDocument.ingestion` v1 schemas (`158` total `@paperforge/shared` runtime exports), deterministic text projection, selected `SourceContext.structuredContext`, and SQLite schema-v1 snapshot comparison.                                                                                         |
| **Phases 04 (`PF-04.3`–`PF-04.7`), 05 & Module Implementation** | **Planned**                                                                                           | Operational native-first hybrid ingestion adapters, visual asset storage, upload routes, ingestion UI, mock-first AI, module HTTP routes, authoring UIs, and export engines.                                                                                                                                                                                                                                                                                             |

### Executable Runtime Code vs. Compile-Time Contracts

- **Executable right now**:
  - Compiled `@paperforge/shared` runtime Zod schemas and pure utilities (`106` runtime exports): infrastructure schemas, `sourceReferenceResolves`, `parseMarkUnits`, `formatMarkUnits`, `AssessmentSchema`, `calculateExamBlueprintMarks`, `calculateExamAssessmentMarks`, `checkExamBlueprintConformity`, `replaceExamLeafQuestion`, `calculateQuizAssessmentMarks`, `checkQuizGenerationConformity`, `replaceQuizQuestion`, `checkSlideOutlineConformity`, `replaceSlide`, `replaceSlideSection`.
  - Backend-local `ServiceError`, pure `resolveSourceContext()`, isolated `createServiceFixtures()`, and recursively frozen `SERVICE_FIXTURE_IDS` under `apps/api/src/services/`.
  - Phase 01 web shell, health endpoint, and quality gates (`pnpm check`).
- **Compile-time TypeScript interfaces only (no operational runtime providers yet)**:
  - `DocumentExtractor`, `ExamBlueprintExtractor`, `ExamGenerationService`, `QuizGenerationService`, `SlideGenerationService` (5 interfaces / 10 async operations) and `ServiceCallOptions` (`AbortSignal` boundary).

---

## 2. Repository Orientation & Required Reading Order

### Key Repository Locations

| Area                                 | Location / Link                                                                                                                                                                                                                                                                                                                                   | Notes                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Canonical AI-agent instructions      | [`AGENTS.md`](../../AGENTS.md)                                                                                                                                                                                                                                                                                                                    | Single tracked AI instruction file (do not create `GEMINI.md` or duplicates)                                      |
| Collaboration workflow               | [`CONTRIBUTING.md`](../../CONTRIBUTING.md)                                                                                                                                                                                                                                                                                                        | Branching, commits, two-tier review, CI inspection                                                                |
| Local setup & run modes              | [`docs/development/setup.md`](./setup.md)                                                                                                                                                                                                                                                                                                         | `pnpm dev`, `pnpm start`, env precedence, troubleshooting                                                         |
| Architecture & boundaries            | [`docs/architecture/overview.md`](../architecture/overview.md) · [`module-boundaries.md`](../architecture/module-boundaries.md) · [`ADR-0007`](../architecture/decisions/0007-educational-domain-architecture.md)                                                                                                                                 | Modular monolith rules, layer boundaries, provisional defaults                                                    |
| Roadmap & open decisions             | [`docs/roadmap.md`](../roadmap.md) · [`system-requirements.md`](../requirements/system-requirements.md) · [`traceability.md`](../requirements/traceability.md)                                                                                                                                                                                    | 47 formal requirements, Phase 03 persistence, and open `DEC-002`–`DEC-007`                                        |
| Shared domain package                | [`packages/shared/src/index.ts`](../../packages/shared/src/index.ts)                                                                                                                                                                                                                                                                              | Single public entry point (`"@paperforge/shared"`); `106` Phase 02 + `52` `PF-04.2` (`158` total) runtime exports |
| Domain contract guides               | [`source-document.md`](../contracts/source-document.md) · [`portable-content.md`](../contracts/portable-content.md) · [`assessment-foundation.md`](../contracts/assessment-foundation.md) · [`exam-domain.md`](../contracts/exam-domain.md) · [`quiz-domain.md`](../contracts/quiz-domain.md) · [`slide-domain.md`](../contracts/slide-domain.md) | Authoritative schema invariants, utilities, and examples                                                          |
| Backend service contracts & fixtures | [`docs/contracts/service-interfaces.md`](../contracts/service-interfaces.md) · [`apps/api/src/services/index.ts`](../../apps/api/src/services/index.ts) · [`apps/api/src/services/fixtures/index.ts`](../../apps/api/src/services/fixtures/index.ts)                                                                                              | Backend-only interfaces, `ServiceError`, `resolveSourceContext`, `createServiceFixtures()`                        |
| Shared test-only fixtures            | `packages/shared/tests/fixtures/{source-documents,assessments,exams,quizzes,slides}/`                                                                                                                                                                                                                                                             | Test-only fixtures excluded from `dist/`; never import into `apps/web` or `apps/api`                              |
| Backend module directories           | `apps/api/src/modules/{exam,quiz,editor,slides}/`                                                                                                                                                                                                                                                                                                 | Feature routes/handlers (currently placeholder `README.md` boundaries)                                            |
| Frontend feature directories         | `apps/web/src/features/{exam,quiz,editor,slides}/`                                                                                                                                                                                                                                                                                                | Feature UIs (currently placeholder pages routed at `/exam`, `/quiz`, `/editor`, `/slides`)                        |
| Quality gate                         | `pnpm check`                                                                                                                                                                                                                                                                                                                                      | Sequential fail-fast: `format:check` -> `lint` -> `typecheck` -> `test` -> `build`                                |

### Required Reading Order (Teammates & AI Coding Assistants)

Before designing or editing code, every teammate and AI coding assistant should read in order:

1. [`AGENTS.md`](../../AGENTS.md) — canonical engineering, dependency, verification, and Git rules.
2. `docs/development/phase-02-handover.md` (this guide) — module readiness, fixture boundaries, and open decisions.
3. The assigned module specification: [Module 1](../modules/01-exam-generator.md), [Module 2](../modules/02-quiz-generator.md), [Module 3](../modules/03-assessment-editor.md), or [Module 4](../modules/04-slide-generator.md).
4. Relevant domain contract guides under `docs/contracts/`.
5. Relevant backend service interfaces in [`docs/contracts/service-interfaces.md`](../contracts/service-interfaces.md).
6. Actual implementation files in the repository before modifying any code.

---

## 3. Shared Foundation Rules & Frontend Fixture Strategy

### Shared Foundation Rules

Every developer and AI coding assistant must preserve these rules:

- Import canonical domain schemas, types, and deterministic utilities exclusively from `"@paperforge/shared"`.
- Reuse accepted Zod schemas and pure mark, conformity, reference-resolution, and selective-replacement utilities rather than reimplementing validation logic.
- Preserve stable UUID v4 identities and variant-specific educational metadata (answers, explanations, rubrics, marking guidance, source references) across edits and handoffs.
- Never recreate or duplicate domain schemas locally inside `apps/web` or `apps/api`.
- Never import private source files across workspace or module boundaries (`packages/shared/src/*`, `packages/shared/tests/*`, or sibling `features/*` / `modules/*` internals).
- Never call Gemini or any external AI provider directly from `apps/web`, and never store API keys or provider credentials in frontend code.
- Never create independent module-specific SQLite databases or duplicate shared document-ingestion parsers.
- Coordinate any shared contract amendment, dependency addition, or shared foundation change with the foundation lead and affected module owners before editing.
- Respect workspace and feature ownership boundaries (`apps/web/src/features/<module>/`, `apps/api/src/modules/<module>/`).
- Run `pnpm check` (and `git diff --check`) before requesting review or integration.
- Use only synthetic or explicitly authorized non-confidential source materials during development and testing (`NFR-PRV-001`).

### Frontend Fixture Strategy (While Phases 03–05 Are Pending)

Teammates may keep small **module-local synthetic fixtures** inside `apps/web/src/features/<module>/` to build and test UI workflows while operational persistence, ingestion, and AI services are pending:

- Every fixture object must conform to the accepted `@paperforge/shared` contracts and be validated with the corresponding shared Zod schema (for example, `ExamAssessmentSchema`, `QuizAssessmentSchema`, `AssessmentSchema`, or `SlideDeckSchema`).
- Keep temporary fixture data adapters cleanly isolated from real HTTP calls in `apps/web/src/lib/api/` so they can be replaced cleanly once Phase 03–05 APIs exist.
- **Do not** import `apps/api` modules into `apps/web`.
- **Do not** import `packages/shared/tests/fixtures/*` into `apps/web` production code (those fixtures are test-only and excluded from `packages/shared/dist/`).
- **Do not** present static fixture behavior as live document extraction, AI generation, or database persistence in UI copy or pull requests.
- Note that backend `createServiceFixtures()` (`apps/api/src/services/fixtures/index.ts`) is strictly a backend test/integration factory — it is **not** a browser fixture package or a live mock-generation HTTP server.

---

## 4. Module-Specific Development Handover

### 4.1 Module 1 — Exam Question Paper Generator (`exam`)

- **Owner**: Foundation Lead · **Spec**: [01-exam-generator.md](../modules/01-exam-generator.md) · **Requirements**: `FR-EXAM-001`–`FR-EXAM-008`
- **Available Contracts & Utilities (`@paperforge/shared`)**:
  - `SourceDocumentSchema`, `SourceReferenceSchema`, `sourceReferenceResolves`
  - `PortableContentSchema`, `MarkUnitsSchema`, `parseMarkUnits`, `formatMarkUnits`
  - `ExamBlueprintCandidateSchema`, `ExamBlueprintSchema`, `ExamAssessmentSchema`, `ExamLeafQuestionSchema` (and supporting 3-level hierarchy, answering-policy, and descriptive/criteria marking schemas)
  - Pure utilities: `calculateExamBlueprintMarks`, `calculateExamAssessmentMarks`, `checkExamBlueprintConformity`, `replaceExamLeafQuestion`
- **Available Backend Service Interfaces (`apps/api/src/services/`)**:
  - `DocumentExtractor`, `ExamBlueprintExtractor`, `ExamGenerationService`, `resolveSourceContext`, `ServiceError`
- **Recommended First Tasks**:
  - Build blueprint candidate review and explicit educator confirmation UI (surfacing extraction issues without silently promoting candidates).
  - Build manual examination blueprint configuration UI (sections, nested hierarchy up to depth 3, optional `choose` policies, exact mark editing via `parseMarkUnits`/`formatMarkUnits`).
  - Build draft examination & marking-scheme review UI backed by synthetic schema-valid fixtures.
  - Lead Phase 03 shared SQLite persistence and private `.data/` storage implementation (`DEC-001`, `OBS-001`).
- **Key Dependencies**: Phase 03 persistence, Phase 04 text-based document ingestion (`DEC-002`), Phase 05 operational mock-first AI (`DEC-003`), `DEC-004` blueprint extraction strategy & exam HTTP routes, and Module 3 assessment handoff. The Phase 03 persistence primitives are implemented on [PR #3](https://github.com/Nazarick0912/PaperForge/pull/3). The module workflow and its adapters are future work.
- **Exclusions**: No hardcoded institutional paper template, no WYSIWYG/A4/PDF export (Module 3), no module-private parser/AI client/OCR.

### 4.2 Module 2 — Interactive Source-Based Quiz Generator (`quiz`)

- **Owner**: Module 2 Developer · **Spec**: [02-quiz-generator.md](../modules/02-quiz-generator.md) · **Requirements**: `FR-QUIZ-001`–`FR-QUIZ-006`
- **Available Contracts & Utilities (`@paperforge/shared`)**:
  - `SourceDocumentSchema`, `SourceReferenceSchema`, `sourceReferenceResolves`
  - `PortableContentSchema`, `MarkUnitsSchema`, `parseMarkUnits`, `formatMarkUnits`, `CognitiveLevelSchema`, `DifficultyLevelSchema`
  - `QuizGenerationConfigSchema`, `QuizAssessmentSchema`, `QuizQuestionSchema`, all four typed question kinds (`QuizMcqQuestionSchema`, `QuizTrueFalseQuestionSchema`, `QuizFillInBlankQuestionSchema`, `QuizShortAnswerQuestionSchema`), `QuizShortAnswerResponseSchema` (`answer.mode: "exact"` vs. `answer.mode: "modelAnswer"`), and `QuizTextMatchingPolicySchema` (`{ caseSensitive: boolean; trimWhitespace: boolean }`)
  - Pure utilities: `calculateQuizAssessmentMarks`, `checkQuizGenerationConformity` (retaining the effective default of `100` mark units when `defaultMarksHundredths` is omitted), `replaceQuizQuestion`
- **Available Backend Service Interfaces (`apps/api/src/services/`)**:
  - `DocumentExtractor`, `QuizGenerationService`, `resolveSourceContext`, `ServiceError`
- **Recommended First Tasks**:
  - Review and ratify provisional `PF-02.5` quiz domain decisions and `DEC-005` authoring scope.
  - Build quiz generation configuration UI (question counts, question kinds, Bloom's cognitive-level selection, default marks).
  - Build fixture-backed quiz question review and lightweight editing UI preserving stable `option.id` / `correctOptionId`, accepted alternatives, matching policies, and required `explanation` fields.
  - Prototype educator-only interactive preview if confirmed within `DEC-005` scope.
- **Key Dependencies**: Shared Phases 03–05 infrastructure, `DEC-005` owner alignment & quiz HTTP routes, and Module 3 handoff / coordinated `DEC-006` Moodle XML rules.
- **Exclusions**: No student-facing delivery, student sessions/accounts, automated student grading, or LMS gradebook (`DEF-004`); no separate parser, AI client, or Moodle XML exporter.

### 4.3 Module 3 — Unified Assessment Editor & Export Engine (`editor`)

- **Owner**: Module 3 Developer · **Spec**: [03-assessment-editor.md](../modules/03-assessment-editor.md) · **Requirements**: `FR-EDIT-001`–`FR-EDIT-008`
- **Available Contracts & Utilities (`@paperforge/shared`)**:
  - Canonical unified union: `AssessmentSchema` (`ExamAssessmentSchema | QuizAssessmentSchema`, discriminated by `kind`) and `Assessment` type _(technically accepted in `PF-02.8-R1-V`; Module 3 owner review pending)_
  - Specialized variants: `ExamAssessmentSchema`, `QuizAssessmentSchema`
  - Common rich-content & mark contracts: `PortableContentSchema`, `MarkUnitsSchema`, `parseMarkUnits`, `formatMarkUnits`, `SourceReferenceListSchema`
  - Variant-specific mark utilities: `calculateExamAssessmentMarks` (offered vs. required marks), `calculateQuizAssessmentMarks`
- **Recommended First Tasks**:
  - Review technically accepted `PF-02.3`–`PF-02.5` and `PF-02.8` contracts (`PortableContent`, `ExamAssessment`, `QuizAssessment`, `AssessmentSchema`; Module 3 owner review remains pending).
  - Build the unified assessment intake shell validating input via `AssessmentSchema` and narrowing exhaustively on `assessment.kind`.
  - Prototype lossless `PortableContent` editing adapters (paragraphs, `bold`/`italic`, flat ordered/unordered lists, inline/block LaTeX math) keeping canonical JSON decoupled from editor library internals.
  - Derive display numbering (`1`, `2(a)(i)`) from canonical array structure and nesting rather than mutating UUID identities.
  - Evaluate candidate PDF (`Playwright`, `KaTeX`) and Moodle XML serializer technologies (`DEC-006`) and prototype A4 print/export preview views.
- **Mandatory Architectural Invariants**:
  - `AssessmentSchema` preserves distinct examination and quiz structures losslessly — do not flatten them into a lowest-common-denominator shape.
  - Intentional post-handoff educator editing (changing marks, counts, or sections) **must not** be rejected merely because it diverges from the original exam blueprint or quiz generation config.
  - Answers, marking guidance/criteria, explanations, accepted alternatives, and source references must survive editing and reordering.
  - `SlideDeck` is **outside Module 3 ownership** and rejected by `AssessmentSchema`.
- **Key Dependencies**: Phase 03 persistence & `.data/` storage, Module 1 & Module 2 handoffs, `DEC-006` editor/math/export library approval, and coordinated `DEC-005` Moodle compatibility alignment.
- **Exclusions**: No slide deck editing/export (Module 4), no document ingestion or primary AI generation, no real-time multi-user CRDT editing; DOCX export (`FR-EDIT-008`) remains deferred (`DEF-005`).

### 4.4 Module 4 — Modular Slide Deck Generator (`slides`)

- **Owner**: Module 4 Developer · **Spec**: [04-slide-generator.md](../modules/04-slide-generator.md) · **Requirements**: `FR-SLIDE-001`–`FR-SLIDE-005`
- **Available Contracts & Utilities (`@paperforge/shared`)**:
  - `SourceDocumentSchema`, `SourceReferenceSchema`, `sourceReferenceResolves`
  - `SlideGenerationConfigSchema`, `SlideOutlineSchema`, `SlideDeckSchema`, `SlideSectionSchema`, `SlideSchema` (four discriminated semantic layouts: `title`, `sectionDivider`, `titleAndContent`, `twoColumn`), math-free `SlideContentSchema`, `SlideAspectRatioSchema` (`"16:9"`), `SlideThemeIdSchema` (`"academic-clean"`, `"slate-minimal"`, `"warm-editorial"`, `"deep-navy"`)
  - Pure utilities: `checkSlideOutlineConformity`, `replaceSlide`, `replaceSlideSection`
- **Available Backend Service Interfaces (`apps/api/src/services/`)**:
  - `DocumentExtractor`, `SlideGenerationService`, `resolveSourceContext`, `ServiceError`
- **Two-Stage Authoring Workflow**:
  1. Validate `SlideGenerationConfig`, project the permitted instructional `SourceContext` via `resolveSourceContext`, invoke `SlideGenerationService.generateSlideOutline`, and review the returned `SlideOutline` (complete `SourceDocument` snapshots are not passed directly to generation services).
  2. Generate the canonical `SlideDeck` from the confirmed `SlideOutline`, the projected instructional `SourceContext`, and a **separately selected final `SlideThemeId`** (rendering preview and PPTX export from the same validated deck).
- **Recommended First Tasks**:
  - Review and ratify `PF-02.6` slide domain contracts (`DEC-007`).
  - Build slide generation configuration form and editable outline review UI.
  - Prototype a 16:9 browser preview supporting all four semantic layouts, plain `speakerNotes`, and controlled themes using local schema-valid fixtures.
  - Prototype identity-preserving selective slide and complete section replacement flows using `replaceSlide` and `replaceSlideSection`.
  - Evaluate concrete visual theme tokens, overflow diagnostics, and candidate `PptxGenJS` PPTX export mapping (`DEC-007`).
- **Key Dependencies**: Shared Phases 03–05 infrastructure and `DEC-007` (theme tokens, preview fidelity, PPTX library confirmation).
- **Exclusions**: Remains fully independent of `AssessmentSchema` and Module 3; no arbitrary slide coordinates/geometry, rich media/video, animations, or third-party PPTX round-trip reconstruction (`DEF-003`).

### 4.5 Per-Module Testing Responsibilities

Every module owner is responsible for:

- **Local domain & adapter validation**: Validate module inputs, UI state conversions, and temporary fixtures against `@paperforge/shared` schemas without duplicating accepted shared-domain unit tests.
- **UI behavior tests**: Vitest + Testing Library coverage under `apps/web/src/` for forms, review states, error/loading states, and identity/metadata preservation.
- **API route tests (once routes are implemented)**: Hono route tests under `apps/api/tests/` covering `ApiErrorResponse` codes, Zod input validation, and service-boundary error mapping.
- **Shared-infrastructure integration tests**: Verify persistence round-trips (Phase 03), ingestion warnings (Phase 04), and mock-AI validation/regeneration safety (Phase 05) when those phases land.
- **Export verification**: Actual A4 PDF rendering/visual checks (Module 3), XML validation & live Moodle import checks (Module 3 + Module 2), and `.pptx` generation/package/PowerPoint+LibreOffice checks (Module 4).
- **Full repository quality gate**: Pass `pnpm check` and `git diff --check` before integration.

---

## 5. Parallel Development Strategy

Work can proceed concurrently across four tracks without duplicating shared infrastructure:

| Track       | Owner                      | Work Unblocked Now (Fixture-Backed / Infrastructure)                                                                                                                                                                                                                                              | Work Requiring Shared Infrastructure (Phases 03–05)                                                                                          |
| ----------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Track A** | Foundation Lead (Module 1) | 1. Phase 03 SQLite persistence & private `.data/` storage (`DEC-001`, `OBS-001`).<br>2. Phase 04 shared document ingestion (`DEC-002`).<br>3. Phase 05 operational mock-first AI & synthetic Gemini evaluation (`DEC-003`).<br>_(Parallel Module 1 blueprint/draft review UI work is permitted.)_ | End-to-end Module 1 blueprint extraction, exam/marking generation, single-question regeneration, persistence, and Module 3 handoff.          |
| **Track B** | Module 2 Owner             | Quiz configuration UI, fixture-backed question review & editing UI, answer/explanation preservation, educator-only preview prototype, module-local validation.                                                                                                                                    | Shared source ingestion, quiz generation & selective regeneration via operational AI service, save/reload persistence, and Module 3 handoff. |
| **Track C** | Module 3 Owner             | Unified assessment editor shell (`AssessmentSchema`), `kind`-narrowed exam/quiz rendering, `PortableContent` editor adapter evaluation, derived display numbering, PDF/Moodle XML tooling evaluation (`DEC-006`).                                                                                 | Persistent assessment load/save, live Module 1 & Module 2 handoff, operational A4 PDF and Moodle XML export pipelines.                       |
| **Track D** | Module 4 Owner             | Slide configuration form, editable outline UI, fixture-backed 16:9 deck preview across 4 semantic layouts, concrete theme token & PPTX mapping evaluation (`DEC-007`).                                                                                                                            | Shared source ingestion, outline/deck generation & selective slide/section regeneration, persistent deck storage, operational PPTX export.   |

### Coordination Requirements

- Feature work proceeds independently on separate task branches inside each developer's assigned frontend and backend directories.
- Do **not** duplicate SQLite persistence, `.data/` storage, document parsers, or AI provider clients inside module folders.
- Any proposed change to `@paperforge/shared`, `apps/api/src/services/`, or shared app shells requires review with the foundation lead and affected module owners first.
- Any new library (`Tiptap`, `KaTeX`, `Playwright`, XML writer, `PptxGenJS`, SQLite driver/ORM, document extractors, AI SDKs) requires dependency and architectural review before installation (`package.json`, `pnpm-lock.yaml`, `allowBuilds: { esbuild: false }`).
- Integration occurs against an agreed repository baseline; actual branch publication and team start milestones require foundation-lead coordination (no dates, commitments, or teammate approvals are assumed here).

---

## 6. Consolidated Export-Readiness Review

Detailed schema rules and candidate mappings live in [`docs/contracts/exam-domain.md`](../contracts/exam-domain.md), [`docs/contracts/quiz-domain.md`](../contracts/quiz-domain.md), and [`docs/contracts/slide-domain.md`](../contracts/slide-domain.md). This section consolidates cross-module readiness and open risks.

### 6.1 Evidence Boundary

- **Implemented**: Canonical domain representations (`ExamAssessment`, `QuizAssessment`, `AssessmentSchema`, `SlideDeck`, `PortableContent`, `SlideContent`) and documented intended export mappings.
- **Not implemented**: Actual PDF, Moodle XML, DOCX, or PPTX exporters, and final library installations (`DEC-006` and `DEC-007` remain **Open**).
- **Not established**: Domain contract validation does **not** establish actual export compatibility. Live **Moodle** import testing, **A4 PDF** rendering inspection, and **PowerPoint / LibreOffice** visual & editability checks remain pending future implementation phases. Any narrow schema or serialization checks in Phase 02 do not represent complete export-engine validation.

### 6.2 Examination PDF (`DEC-006`, Owner: Module 3)

- **Intended mappings**: Examination `title`, ordered `sections` & `instructions`, mandatory (`all`) and optional (`choose` `requiredCount`-of-`M`) answering policies, fixed 3-level nested question hierarchy, structure-derived numbering, offered vs. required marks (`calculateExamAssessmentMarks` + `formatMarkUnits`), `PortableContent` blocks/marks, inline & block LaTeX math, `modelAnswer`, descriptive `guidance`, and criteria-based marking rubrics.
- **Intended outputs**: Separate **examination-paper view** and **marking-scheme view**, rendered as A4 PDF.
- **Candidate technologies (unfinalized)**: `Playwright` (HTML-to-PDF) and `KaTeX` (math rendering).
- **Key open risks & required verification**: A4 pagination and page-break stability, avoiding broken splits across nested subquestions/marking tables, LaTeX math rendering and graceful diagnostics for invalid LaTeX (`ASM-INV-11`), print CSS fidelity, Windows portability, font availability, and browser binary/dependency footprint. Requires actual PDF generation and visual inspection on Windows and Linux.

### 6.3 Quiz Moodle XML (`DEC-005` & `DEC-006`, Owner: Module 3, coordinated with Module 2)

| Canonical `QuizQuestion` Type                                                   | Intended Moodle XML Mapping                             |
| ------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Single-answer MCQ (`kind: "mcq"`)                                               | `multichoice`                                           |
| True/False (`kind: "trueFalse"`)                                                | `truefalse`                                             |
| Single fill-in-the-blank (`kind: "fillInBlank"`)                                | `cloze`, or explicitly disclosed `shortanswer` fallback |
| Exact-answer short answer (`kind: "shortAnswer"`, `answer.mode: "exact"`)       | `shortanswer`                                           |
| Model-answer short answer (`kind: "shortAnswer"`, `answer.mode: "modelAnswer"`) | `essay` with manual grading guidance                    |

- **Key compatibility review points**: Stable `correctOptionId` mapping, `acceptedAnswers` alternative grading entries, `QuizTextMatchingPolicy` (`{ caseSensitive: boolean; trimWhitespace: boolean }`; literal accepted-answer matching only — no whitespace collapsing or fuzzy normalization), escaping literal Moodle wildcards (`*`) and backslashes (`\`) plus XML/Cloze delimiter escaping, exact fractional mark conversion from `marksHundredths`, `explanation` -> feedback mapping, inline/block LaTeX math delimiter conventions in Moodle, manual-grading semantics for `answer.mode: "modelAnswer"` short answers (not automatically graded), and canonical metadata without a direct Moodle equivalent (e.g., `sourceReferences`, `cognitiveLevel`, `difficulty`).
- **Strict honesty rule**: Future exporters must **explicitly detect and report** unsupported or lossy constructs rather than silently emitting invalid XML or silently dropping semantics. Candidate mappings are **not** verified live Moodle behavior; actual XML schema validation and live Moodle import verification are mandatory before claiming export readiness.

### 6.4 Slide PPTX (`DEC-007`, Owner: Module 4)

- **Intended mappings**: Explicit `"16:9"` aspect ratio, four semantic layouts (`title`, `sectionDivider`, `titleAndContent`, `twoColumn`), four controlled `SlideThemeId` tokens, native editable slide text, paragraphs, ordered/unordered lists, `bold`/`italic` marks, two-column content zones, plain-text `speakerNotes`, and ordered `sections`/`slides`.
- **Candidate technology (unfinalized)**: `PptxGenJS`.
- **Key open risks & required verification**: Concrete visual theme tokens (colors, fonts, margins), layout geometry and text wrapping, text-overflow diagnostics, preview vs. PPTX layout parity (**do not claim pixel-identical rendering**), native PowerPoint text editability, speaker-note preservation, and rendering differences between Microsoft PowerPoint and LibreOffice Impress. Requires actual `.pptx` generation, archive inspection, and visual verification in PowerPoint/LibreOffice.

### 6.5 Consolidated Export-Readiness Matrix

| Target              | Canonical Input                                   | Intended Output                                                 | Candidate Technology                             | Known Compatibility Risks                                                                                                               | Owning Module              | Required Future Verification                                            | Current Status                                                   |
| ------------------- | ------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Exam PDF**        | `ExamAssessment` (via `AssessmentSchema`)         | Separate A4 Exam Paper PDF & Marking Scheme PDF                 | `Playwright`, `KaTeX` _(unfinalized, `DEC-006`)_ | A4 pagination, nested question splits, invalid LaTeX diagnostics, font/Windows portability, binary footprint                            | Module 3                   | Automated PDF generation + visual A4 & math inspection                  | **Not implemented** _(contract ready; `DEC-006` open)_           |
| **Quiz Moodle XML** | `QuizAssessment` (via `AssessmentSchema`)         | Moodle XML `.xml` import file + explicit incompatibility report | Dedicated XML writer _(unfinalized, `DEC-006`)_  | Cloze vs. shortanswer fallback, `*`/`\` & XML escaping, whitespace/case policies, fractional marks, LaTeX delimiters, unmapped metadata | Module 3 _(with Module 2)_ | XML well-formedness tests + live Moodle import testing                  | **Not implemented** _(contract ready; `DEC-005`/`DEC-006` open)_ |
| **Slide PPTX**      | `SlideDeck` _(independent of `AssessmentSchema`)_ | Editable 16:9 `.pptx` presentation with speaker notes           | `PptxGenJS` _(unfinalized, `DEC-007`)_           | Concrete theme tokens, wrapping/overflow, preview/export parity, native editability, PowerPoint vs. LibreOffice differences             | Module 4                   | `.pptx` generation + archive inspection + PowerPoint/LibreOffice review | **Not implemented** _(contract ready; `DEC-007` open)_           |

---

## 7. Module-Owner Review Checklist

Technical acceptance verifies schema soundness, determinism, and repository integrity; it does **not** replace individual module-owner ratification. Any later requested contract amendments must follow the coordinated shared-change process in [`CONTRIBUTING.md`](../../CONTRIBUTING.md).

### Current Owner Review Status

| Module                  | Owner              | Contract Scope to Review                                                    | Owner Review Status                                                     |
| ----------------------- | ------------------ | --------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Module 1 (`exam`)**   | Foundation Lead    | Shared architecture (`ADR-0007`), `PF-02.2`–`PF-02.4`, `PF-02.7`, `PF-02.8` | **Foundation-lead authored/aligned** _(cross-module M3 review pending)_ |
| **Module 2 (`quiz`)**   | Module 2 Developer | `PF-02.2`, `PF-02.3`, `PF-02.5`, `PF-02.7`, `PF-02.8` (`DEC-005`)           | **Pending**                                                             |
| **Module 3 (`editor`)** | Module 3 Developer | `PF-02.3`, `PF-02.4`, `PF-02.5`, `PF-02.8` (`DEC-006`)                      | **Pending**                                                             |
| **Module 4 (`slides`)** | Module 4 Developer | `PF-02.2`, `PF-02.6`, `PF-02.7` (`DEC-007`)                                 | **Pending**                                                             |

### Review Items by Module

- **Module 1 (Foundation Lead)**:
  - [ ] Shared modular-monolith architecture and layer boundaries (`ADR-0007`).
  - [ ] Text-based source ingestion scope (`PF-02.2`) and `resolveSourceContext` metadata-projection rules (`PF-02.7`).
  - [ ] Examination blueprint candidate vs. confirmed blueprint semantics (`PF-02.4`).
  - [ ] Fixed 3-level examination hierarchy and optional answering policies.
  - [ ] Descriptive and criteria-based marking schemes and exact hundredths mark aggregation.
  - [ ] Blueprint conformity checks and selective leaf-question regeneration boundaries.
  - [ ] Shared infrastructure boundaries for Phases 03–05 (`DEC-001`–`DEC-004`).
- **Module 2 Owner**:
  - [ ] Supported quiz question types (`mcq`, `trueFalse`, `fillInBlank`, `shortAnswer`).
  - [ ] `QuizGenerationConfig` parameters and source-reference requirements.
  - [ ] Omitted `100`-unit default mark convention and editable per-question marks.
  - [ ] Correct-answer semantics (stable MCQ option IDs, boolean T/F, `answer.mode: "exact"` vs. `answer.mode: "modelAnswer"` short answers).
  - [ ] Accepted alternative answers and literal `QuizTextMatchingPolicy` behavior.
  - [ ] Required `explanation` field semantics.
  - [ ] Selective question regeneration constraints (`replaceQuizQuestion`) and provisional `DEC-005` authoring scope.
  - [ ] Module 3 handoff and Moodle XML export compatibility expectations.
- **Module 3 Owner**:
  - [ ] Unified `AssessmentSchema` / `Assessment` intake (`kind: "exam" | "quiz"`).
  - [ ] Variant-specific examination and quiz structures preserved without flattening.
  - [ ] `PortableContent` block/inline/LaTeX math contract (`PF-02.3`).
  - [ ] Intentional post-handoff editing preservation (independent of original generation conformity).
  - [ ] Structure-derived display numbering over immutable UUID identities.
  - [ ] Examination paper vs. marking-scheme view requirements.
  - [ ] PDF and Moodle XML mappings and open `DEC-006` tooling choices.
  - [ ] Future Phase 03 persistence handoff boundaries.
- **Module 4 Owner**:
  - [ ] Separate `SlideOutline` and canonical `SlideDeck` structure (`PF-02.6`).
  - [ ] Two-stage generation workflow (outline review -> deck generation).
  - [ ] Separate final `SlideThemeId` selection at deck generation.
  - [ ] Four supported semantic slide layouts (`title`, `sectionDivider`, `titleAndContent`, `twoColumn`) and math-free `SlideContent`.
  - [ ] Plain-text `speakerNotes` semantics.
  - [ ] Identity-preserving selective slide (`replaceSlide`) and complete section (`replaceSlideSection`) regeneration.
  - [ ] Single-model 16:9 browser preview and PPTX export responsibilities (`DEC-007`).

---

## 8. Phase 02 Completion Governance

Phase 02 distinguishes four separate completion states. Do **not** conflate them or claim later states without direct verification evidence:

| Governance State                               | Required Criteria                                                                                                                                                                                                                                          | Current Status (`PF-02.8-F`)                                                                                                                                                                                                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **State 1 — Technically accepted**             | `PF-02.8` implementation complete, independent acceptance passed, full `pnpm check` passed, exact `106` shared runtime export inventory verified, cross-module integration tests passed, repository/dependency integrity verified, documentation accurate. | **Complete** — all eight Phase 02 milestones (`PF-02.1`–`PF-02.8`) technically accepted (`PF-02.8-D` `REQUEST CORRECTIONS` -> `PF-02.8-R1` -> `PF-02.8-R1-V` `ACCEPT`, `OBS-P02-022`–`024` closed; `1,124` tests across `29` files, `106` shared runtime exports). |
| **State 2 — Locally committed**                | Formal acceptance completed, final documentation synchronized, one atomic Git commit recorded, clean working tree.                                                                                                                                         | `PF-02.1`–`PF-02.7` **committed on `Naz`**; `PF-02.8` atomic closure commit recorded during `PF-02.8-F` (verify via `git log -n 1` / `git status`).                                                                                                                |
| **State 3 — Remotely published & CI-verified** | Explicit authorization to publish the branch, confirmed remote commit SHA, hosted GitHub Actions CI passed on both `windows-latest` and `ubuntu-latest` for the published Phase 02 revision.                                                               | **Complete.** [PR #2](https://github.com/Nazarick0912/PaperForge/pull/2) merged the accepted Phase 02 head `33ac177`, and [CI run 46444407313](https://github.com/Nazarick0912/PaperForge/actions/runs/46444407313) passed on both platforms.                      |
| **State 4 — Team-reviewed & integrated**       | Actual Module 2–4 owner reviews completed, coordinated resolution of any requested amendments, pull-request/branch review completed, authorized integration into the agreed target branch.                                                                 | **Integrated through [PR #2](https://github.com/Nazarick0912/PaperForge/pull/2).** Individual Module 2–4 owner ratification remains unverified.                                                                                                                    |

Technical acceptance, the merge, and hosted verification are recorded above. Team ratification still requires evidence from the individual module owners.

---

## 9. `PF-04.2` Shared Hybrid-Ingestion Contract Coordination (Modules 1–4)

> **Governance status**: `DEC-002` and `PF42-D01`–`PF42-D06` were approved on 4 December 2026 ([ADR-0009](../architecture/decisions/0009-hybrid-document-ingestion-contracts.md)), implemented in `PF-04.2-B`, and updated with focused audit corrections in `PF-04.2-R1`. **Independent re-verification (`PF-04.2-R1-V`), final technical acceptance, and individual Module 2–4 owner review have not yet occurred.**

- **Unchanged interfaces**:
  - `SourceSegment`, `SourceLocator`, `SourceReference`, `ExtractionStatus`, `ExtractionWarning`, and `sourceReferenceResolves()` keep their exact Phase 02 fields and semantics.
  - `AssessmentSchema`, `ExamAssessmentSchema`, `QuizAssessmentSchema`, `PortableContentSchema`, `SlideDeckSchema`, and all existing mark/conformity/replacement utilities are completely unchanged.
  - `DocumentExtractor`, `ExamBlueprintExtractor`, `ExamGenerationService`, `QuizGenerationService`, and `SlideGenerationService` preserve their exact TypeScript method signatures.
  - Legacy `SourceDocument` snapshots without `ingestion` remain valid unchanged, and `resolveSourceContext()` omits `structuredContext` on legacy sources so legacy context outputs stay identical.
- **New shared contracts and utilities (`"@paperforge/shared"`, `+52` runtime exports)**:
  - Optional `SourceDocument.ingestion` (`SourceIngestionDetailsSchema`, `version: 1`) carrying 1:1 `segmentEvidence` (`text`, `table`, `equation`, `figure`, `chart`), explicit `extractionLosses`, `visualAssets`, `auxiliaryContent`, and `unresolvedVisuals`.
  - Pure deterministic projection helpers `projectSourceSegmentText()` and `projectSourceTableText()`.
- **How Modules 1, 2, and 4 consume structured evidence & visual asset descriptors**:
  - Continue resolving educator-selected references through `resolveSourceContext(requestedReferences, availableDocuments)`.
  - Text-only paths continue reading `entry.selectedSegments[*].text`, which carries exact native text or deterministic, origin-attributed compatibility text for structured/AI segments (note: compatibility text is educational content, not an authenticated metadata format — use `structuredContext.segmentEvidence[*]` for trusted `origin`, `uncertainty`, `extractionLosses`, and `provenance`).
  - Enriched-aware consumers read optional `entry.structuredContext` (`{ version, segmentEvidence, visualAssets }`), which is already scoped strictly to selected segments, strips optional `interpretation` at both type and runtime levels, retains only directly referenced visual assets plus ancestor original/derived lineage, and excludes unselected evidence, unreferenced sibling assets, auxiliary content (including PPTX speaker notes and floating DOCX text boxes), and unresolved visual records.
  - Treat `structuredContext.visualAssets` as **metadata descriptors only** — they do not authorize reading or transmitting raw image bytes, and physical asset storage/retrieval belongs to `PF-04.4`.
  - PF-04.3-B2 provides the running native PDF workflow at `/ingestion`. Persisted source IDs identify immutable snapshots across restarts. See the [ingestion development guide](./pdf-ingestion.md) for the HTTP contract and the PF-04.3-C verification procedure. Independent PF-04.3-C acceptance remains pending.
- **Module 3 (Assessment Editor & Export) & output-domain boundary**:
  - Module 3 requires no immediate code change; `PortableContent`, `ExamAssessment`, `QuizAssessment`, and `SlideDeck` intentionally do **not** add image blocks or source-asset references yet. Any future reuse of extracted visual assets inside generated exam/quiz/slide outputs requires a separate demonstrated module requirement and coordinated contract review.
- **Required teammate synchronization**:
  - Because Phase 02 `SourceDocumentSchema` enforces `z.strictObject`, older `@paperforge/shared` revisions reject newly enriched snapshots carrying `ingestion`. All four teammates must update to the same `@paperforge/shared` revision before exchanging enriched snapshots.
