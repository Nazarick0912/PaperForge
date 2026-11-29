# ADR-0007: Educational Domain Architecture, Provisional Module Defaults, and Incremental Contract Releases

## Status

Foundation lead-approved architectural direction (`PF-02.1-E`, documentation closure only). Individual module-owner review for Modules 2–4 has **not** yet been independently obtained; this record does **not** claim unanimous team sign-off. Concrete Zod schemas, service interfaces, API endpoints, database tables, and module implementations remain pending `PF-02.2` through Phase 05+.

## Context

Phase 01 established and verified the three-workspace TypeScript modular monolith (`@paperforge/web`, `@paperforge/api`, `@paperforge/shared`), loopback HTTP foundation, compiled shared contract package, ESLint import-boundary checks, and cross-platform CI (merged baseline `67c5c8e3e9b8a412dbf2faa12b59c773d01abf52`, code revision `4598b66`).

Before implementing educational Zod schemas in `@paperforge/shared` (`PF-02.2`–`PF-02.8`) or building shared backend infrastructure in later phases, the team needs a single canonical architectural direction covering:

- Shared educational domain families and entity-identity rules.
- Provisional module design defaults for Modules 1–4 (clearly separated from finalized contracts).
- Clean boundaries between domain models, transport envelopes, service interfaces, persistence records, provider outputs, and frontend UI state.
- Resolution of cross-module requirements ambiguities.
- An incremental contract release sequence and phase allocation (`Phase 02` contracts through `Phase 05+` infrastructure and module implementation) so modules can begin parallel development without waiting for every shared contract or backend service to finish.

This ADR preserves accepted ADRs [0001](./0001-modular-monolith.md)–[0006](./0006-ai-provider-strategy.md) and refines the broad "Phase 02+" implementation timeline noted in earlier documentation into explicit phase allocations (`Phase 02` through `Phase 05+`).

## Decision

### 1. Eight Foundation Lead-Approved Architectural Principles

1. **Three educational domain families**: Organize shared educational domain models into three core families — **source documents**, **assessments**, and **slides** — rather than four disconnected per-module schemas.
2. **One shared `SourceDocument` representation**: Modules 1, 2, and 4 consume one normalized `SourceDocument` representation carrying ordered content segments, available provenance metadata (such as document, page, slide, or section references), and explicit extraction warnings.
3. **Canonical assessment family with specialized variants**: Model examinations (Module 1) and quizzes (Module 2) as specialized variants of one canonical assessment family consumed uniformly by Module 3, rather than duplicating assessment wrappers or forcing lossy ad-hoc conversion.
4. **Stable entity identifiers independent of displayed numbering and ordering**: Assign stable, opaque entity identifiers to sections, questions, subquestions, options, slides, and blueprints independent of display numbering (`1`, `1(a)`, `A`, slide index) and array order, so reordering, insertion, deletion, and selective regeneration remain unambiguous.
5. **Examination blueprints separate from generated assessments**: Keep `ExamBlueprint` (structural template and mark plan) modeled separately from generated examination assessments. Blueprint constraints govern generation and regeneration; intentional later edits in Module 3 are permitted without mutating historical blueprints or falsely claiming continued blueprint conformity.
6. **Portable educational content boundary**: Represent editable educational rich text and math using a minimal, portable, library-independent content boundary in `@paperforge/shared` rather than coupling shared schemas directly to editor-specific internal state (such as ProseMirror/Tiptap node internals or transient cursor/UI state).
7. **Safe selective regeneration**: Validate replacement content against `@paperforge/shared` Zod schemas and deterministic domain rules **before** applying any replacement, preserving unrelated entities intact and leaving the prior saved artifact unchanged if regeneration fails.
8. **Incremental contract releases enabling parallel development**: Release shared contracts in staged milestones (`PF-02.1`–`PF-02.8`) paired with representative validated fixtures so modules can start parallel UI/workflow work behind feature-specific readiness gates and module-local deterministic substitutes without waiting for all of Phase 02 or Phases 03–05 to complete.

### 2. Shared Architectural Boundaries and Model Separation

Preserve the accepted modular monolith ([ADR-0001](./0001-modular-monolith.md)), three workspace packages (`@paperforge/web`, `@paperforge/api`, `@paperforge/shared`), runtime-independent Zod schemas exported exclusively through `"@paperforge/shared"` ([ADR-0003](./0003-shared-contracts.md)), no private cross-module imports, shared ingestion for Modules 1, 2, and 4 ([ADR-0005](./0005-document-ingestion-scope.md)), shared assessment compatibility for Modules 1, 2, and 3, centralized backend AI ([ADR-0006](./0006-ai-provider-strategy.md)) and persistence, structural and deterministic domain validation, educator review, mock-first development, and private local storage under `.data/` ([ADR-0004](./0004-local-execution.md)). Do **not** introduce additional architectural layers or generic infrastructure frameworks.

Maintain explicit separation across six distinct artifact boundaries:

| Boundary Layer               | Location & Ownership                                                                 | Responsibility & Rule                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Domain models**            | `@paperforge/shared` (`packages/shared/src/`)                                        | Runtime-independent canonical Zod schemas and inferred TypeScript types for source documents, blueprints, assessments, and slide decks.                                                                         |
| **API transport contracts**  | `@paperforge/shared` + `apps/api/src/modules/*`                                      | Request/response DTO envelopes and standardized `ApiErrorResponse` shapes validated at HTTP boundaries (provisional module namespaces remain subject to Phase 02 API contract approval).                        |
| **Service interfaces**       | `apps/api/src/services/*` (interfaces in `PF-02.7`; implementations in Phases 04–05) | Typed backend orchestration contracts for document ingestion and AI generation/regeneration so modules depend on stable interfaces rather than concrete libraries or SDKs.                                      |
| **Persistence models**       | `apps/api/src/infrastructure/{database,storage}/` (Phase 03) + runtime `.data/`      | SQLite schemas, repository mappings, and private `.data/` file handles; backend infrastructure source code belongs under `apps/api/src/`, while runtime data belongs under gitignored repository-root `.data/`. |
| **Provider-specific output** | Inside backend adapters (`services/documents/`, `services/ai/`)                      | Raw parser or LLM SDK responses; never exposed directly to modules or the browser and always normalized and validated against `@paperforge/shared` Zod schemas before crossing the adapter boundary.            |
| **Frontend state**           | `apps/web/src/features/*`                                                            | Ephemeral UI state (active selection, editor viewport/cursor/undo state, form draft buffers, loading/error states); kept strictly separate from canonical persisted domain models.                              |

### 3. Provisional Module Design Defaults

> **Provisional Status**: The defaults below are **foundation lead-approved starting directions** for contract design in `PF-02.2`–`PF-02.6`. They are **not** finalized Zod schemas, finalized API contracts, or unanimously ratified by individual module owners. Coordinate finalized cross-module contracts with affected module developers before locking schemas.

#### Module 1 — Exam Question Paper Generator (subject to `PF-02.4`)

- Past-year examination papers are **optional** structural references; **educator-authored blueprints** are supported as an alternative when no past paper is uploaded.
- Separate **structural references** (past-year papers) from **instructional sources** (syllabuses, lecture notes, readings).
- Flexible examination sections (no hardcoded Sections A/B/C, fixed question count, or fixed total marks).
- Hierarchical questions and subquestions.
- Initial scope targets compulsory questions and simple equal-mark **choose-N-of-M** optional question groups.
- Mandatory educator blueprint confirmation prior to question generation.
- Deterministic mark-allocation validation (question/subquestion counts and section/total mark sums).
- `Easy`, `Medium`, and `Hard` difficulty candidates.
- **Bloom's Revised Taxonomy** as cognitive metadata, modeled separately from difficulty.
- Model answers and question-linked marking criteria/rubrics.
- Atomic replacement of regenerated question content together with its paired marking guidance; preserve target identity, position, and allocated marks by default.
- Permit intentional post-handoff edits in Module 3 without falsely claiming continued conformity to the original blueprint.
- _Remaining subject to `PF-02.4`_: exact hierarchy depth, marks precision (integer vs. fractional), exact question types, optional-question validation rules, and blueprint extraction strategy (heuristic, AI-assisted, or hybrid).

#### Module 2 — Interactive Source-Based Quiz Generator (subject to `PF-02.5`)

- Initial question-type scope: **MCQ**, **True/False**, **fill-in-the-blank**, and **short-answer**.
- Single-correct-answer MCQs with **four options by default** and **stable option identifiers**.
- Boolean True/False answers.
- Single-blank fill-in-the-blank questions initially.
- Suggested short answers and accepted alternatives where applicable.
- Editable default allocation of **one mark per question**.
- Required generated explanations per quiz item.
- **Bloom's Revised Taxonomy** guidance and item-level cognitive tags.
- Lightweight educator review, editing, item removal, individual question regeneration, and optional **educator-only preview** (authoring workflow only).
- Lossless structured handoff to Module 3.
- Explicitly excludes student-facing quiz sessions, student enrollment, live proctoring, or gradebooks.
- _Remaining subject to `PF-02.5`_: exact question schemas, grading/matching behavior, and Moodle XML mappings.

#### Module 3 — Unified Assessment Editor & Export Engine (subject to `PF-02.3`, `PF-02.5`, and Module 3 implementation decisions)

- One unified editor workspace consuming distinct **exam** and **quiz** assessment variants from the shared assessment family.
- Minimal portable rich content: **paragraphs**, **emphasis**, **lists**, and **inline/block mathematical expressions** as initial content candidates.
- **LaTeX notation** for mathematical expression content.
- Educational metadata separated from formatting and transient editor state.
- Stable question identities with **derived display numbering**.
- Preservation of marks, answers, explanations, rubrics, and available source references across editing and export.
- Separate **examination paper** and **marking scheme** export views.
- Printable **A4** examination preview.
- **PDF** examination export and supported **Moodle XML** quiz export, with explicit reporting of unsupported export constructs rather than silent dropping or invalid output.
- **DOCX** export (`FR-EDIT-008`) remains deferred.
- _Candidate tools (not finalized dependencies)_: `Tiptap`, `KaTeX`, and `Playwright` (plus an XML writer library). Exact content schemas, editor compatibility, and export behavior remain subject to `PF-02.3`, `PF-02.5`, and Module 3 implementation decisions.

#### Module 4 — Modular Slide Deck Generator (subject to `PF-02.6`)

- Separate **slide outline** and **saved slide deck** representations.
- Stable slide and section identities with ordered slide content.
- Initial content scope: **titles**, **paragraphs**, and **bullet lists**.
- Predefined layouts, controlled themes, default **16:9** aspect ratio, and optional speaker notes.
- Selective slide and section regeneration preserving selected slide identities, positions, and slide count by default while preserving all unselected slides intact.
- Validate replacement content before applying it; failed regeneration preserves the original saved deck unchanged.
- Browser presentation preview and PPTX export consume the **same canonical validated deck**.
- Arbitrary third-party PPTX reconstruction, complex animation timelines, and embedded video authoring remain deferred or excluded.
- _Candidate tool (not finalized dependency)_: `PptxGenJS`. Exact content blocks, layouts, notes, theme representation, and export compatibility remain subject to `PF-02.6`.

### 4. Requirements Ambiguities Resolved

The following cross-module interpretations clarify existing requirements without altering accepted requirement IDs:

1. **Structural vs. instructional inputs**: Past-year examination papers provide structural references (and are optional when educators author a blueprint directly); syllabuses, lecture notes, and readings provide educational grounding.
2. **Extraction vs. blueprint interpretation**: Document extraction (`SourceDocument` production) and examination blueprint interpretation (Module 1 structural analysis) are distinct responsibilities; shared document ingestion does not perform exam-specific blueprint interpretation.
3. **Educator-only quiz workflows**: Quiz workflows in Module 2 are educator authoring workflows (which may include lightweight educator-only preview), not student-facing quiz sessions or LMS delivery.
4. **Source-reference survival without factual re-verification**: Available source references should survive educator editing unless deliberately changed or removed, without implying that educator-edited content remains automatically factually verified against the original source.
5. **Blueprint conformity vs. post-handoff edits**: Blueprint constraints govern exam generation and Module 1 regeneration; intentional later edits in Module 3 are allowed without falsely claiming continued conformity to the original blueprint.
6. **Lightweight educator review**: Educator review means generated outputs remain editable drafts inspected before export/use; it does **not** mandate an elaborate multi-stage approval-state or locking system.
7. **Code vs. runtime storage placement**: Backend infrastructure source code belongs under `apps/api/src/{services,infrastructure}/`; runtime databases, uploads, and generated artifacts belong under private gitignored repository-root `.data/`.

### 5. Updated Phase Allocation & Incremental Contract Release Strategy

Earlier Phase 01 documentation referred broadly to "Phase 02" for both contracts and shared backend infrastructure. This ADR establishes the refined phase allocation:

- **Phase 02 — Educational Domain Contracts & Core Service Interfaces (`PF-02.1`–`PF-02.8`)**:
  - `PF-02.1` — Domain Architecture & Requirements Alignment _(this closure task: `PF-02.1-E`)_.
  - `PF-02.2` — Shared `SourceDocument` Contract.
  - `PF-02.3` — Unified Assessment & Question Contracts.
  - `PF-02.4` — Examination Domain Contracts.
  - `PF-02.5` — Quiz Domain Contracts.
  - `PF-02.6` — Slide Deck Domain Contracts.
  - `PF-02.7` — Core Service Interfaces & Mock Fixtures.
  - `PF-02.8` — Contract Integration & Module Readiness.
- **Phase 03 — Local Persistence & Private `.data/` Storage Implementation** (`DEC-001`, `OBS-001`).
- **Phase 04 — Shared Document Ingestion Implementation** (`DEC-002` extraction libraries & adapters).
- **Phase 05 — Shared AI-Provider Implementation** (`DEC-003` mock provider first, then controlled Gemini free-tier evaluation).
- **Subsequent Phases — Module Feature, Export, & Integration Delivery** (parallel module feature work may begin earlier as soon as feature-specific contract readiness gates below are met).

#### Parallelism & Incremental Release Rules

- After `PF-02.2` (`SourceDocument`), **assessment contracts (`PF-02.3`)** and **slide deck contracts (`PF-02.6`)** may proceed independently in parallel.
- Once the assessment foundation (`PF-02.3`) is stable, **examination specialization (`PF-02.4`)** and **quiz specialization (`PF-02.5`)** may proceed in parallel.
- Representative Zod-validated fixtures should accompany each contract release so consumers can build and test immediately.
- Module developers may use **module-local deterministic substitutes** (in-memory fixtures/stubs inside their own module boundary) to build UI workflows and validation logic before Phases 03–05 shared services are complete, without building competing parsers, databases, or AI SDK clients.
- Modules do **not** need to wait for all of `PF-02.1`–`PF-02.8` to complete before starting gated module work.
- Finalized cross-module contracts must be coordinated with affected module owners before locking exports in `@paperforge/shared`.

#### Feature-Specific Module Readiness Gates

| Module                         | Can Start UI & Local Workflow Development After                                                                                                                             | Full Cross-Module / Shared-Service Integration Requires                                                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Module 1 (Exam)**            | `PF-02.2` (`SourceDocument`) + `PF-02.4` (Exam blueprint & exam draft contracts, building on `PF-02.3`)                                                                     | `PF-02.7` (service interfaces & fixtures), Phase 03 persistence, Phase 04 ingestion, Phase 05 AI, and Module 3 handoff alignment                             |
| **Module 2 (Quiz)**            | `PF-02.2` (`SourceDocument`) + `PF-02.5` (Quiz contracts, building on `PF-02.3`)                                                                                            | `PF-02.7` (service interfaces & fixtures), Phase 03 persistence, Phase 04 ingestion, Phase 05 AI, and Module 3 handoff alignment                             |
| **Module 3 (Editor & Export)** | `PF-02.3` (Unified assessment & portable rich content contracts) for core editor shell; `PF-02.4` for exam/marking-scheme views & PDF; `PF-02.5` for quiz/Moodle XML export | Confirmed candidate libraries (`DEC-006`: editor/math/PDF/XML writer), Phase 03 persistence & `.data/` artifact handling, and Module 1/2 handoff integration |
| **Module 4 (Slides)**          | `PF-02.2` (`SourceDocument`) + `PF-02.6` (Slide outline & deck contracts — independent of `PF-02.3`–`PF-02.5`)                                                              | `PF-02.7` (service interfaces & fixtures), confirmed `PptxGenJS` decision (`DEC-007`), Phase 03 persistence, Phase 04 ingestion, and Phase 05 AI             |

## Alternatives Considered

1. **Wait for all schemas (`PF-02.2`–`PF-02.8`) and all backend services (Phases 03–05) before any module starts**: Maximizes upfront certainty, but serializes a four-student project and creates avoidable schedule bottlenecks before the late-January 2027 deadline.
2. **Store raw editor-library JSON (e.g., Tiptap/ProseMirror documents) directly as the canonical `@paperforge/shared` assessment schema**: Avoids a thin adapter in Module 3, but couples Modules 1, 2, AI structured outputs, deterministic validation, and Moodle XML/PDF exporters to a single unconfirmed UI library.
3. **Model exams and quizzes as completely unrelated schemas with ad-hoc conversion inside Module 3**: Simplifies early isolation for Modules 1 and 2, but duplicates editor state, numbering, rich content, math, source references, and persistence handling in Module 3.
4. **Embed blueprint constraints directly inside mutable assessment documents as permanent invariants**: Prevents post-handoff divergence, but blocks educators from making legitimate manual edits in Module 3 after transfer.

## Consequences

### Positive

- Clear, non-overlapping domain families and entity-identity rules let four developers build compatible features in parallel.
- Separating portable content from editor internals and provider outputs keeps `@paperforge/shared` small, testable, and library-independent.
- Incremental contract releases (`PF-02.2`–`PF-02.8`) unlock Module 4 as soon as `PF-02.2` + `PF-02.6` land, and unlock Module 3 core editing as soon as `PF-02.3` lands.

### Negative / Trade-offs

- Provisional defaults require explicit review and confirmation with individual module owners during `PF-02.2`–`PF-02.6` so assumptions do not harden silently.
- Separating portable rich content from candidate editor internals (`Tiptap`) and persistence records requires thin, explicit mapping adapters in Module 3 and Phase 03 repositories.

## Scope and Unresolved Details

- **Recorded now (`PF-02.1-E`)**: Eight foundation lead-approved architectural principles, six layer boundaries, provisional defaults for Modules 1–4, seven clarified requirements interpretations, updated Phase 02–05 allocation, and incremental release / module readiness gates.
- **Unresolved / Pending** (all open decisions `DEC-001`–`DEC-007` remain open until their target milestones):
  - Independent review and ratification by Module 2, Module 3, and Module 4 owners.
  - Concrete Zod schemas and fixtures in `@paperforge/shared` (`PF-02.2`–`PF-02.6`) and core service interfaces (`PF-02.7`–`PF-02.8`).
  - `DEC-001` (SQLite driver/ORM, `.data/` layout, `OBS-001` sidecars — Phase 03).
  - `DEC-002` (`SourceDocument` schema in `PF-02.2`; extraction library benchmark — `unpdf`, `Mammoth`, `MarkItDown` with Python review — in Phase 04).
  - `DEC-003` (Shared AI service interface in `PF-02.7`; mock provider and controlled Gemini free-tier evaluation in Phase 05).
  - `DEC-004` (`PF-02.4` exam hierarchy depth, marks precision, optional-question rules, blueprint extraction strategy).
  - `DEC-005` (`PF-02.5` quiz schemas, grading behavior, Moodle XML mapping).
  - `DEC-006` (`PF-02.3`/`PF-02.5` content schemas; confirmation of `Tiptap`, `KaTeX`, `Playwright`, XML writer in Module 3 implementation).
  - `DEC-007` (`PF-02.6` slide block/layout/theme schemas; `PptxGenJS` confirmation in Module 4 implementation).
