# PaperForge System Requirements

This document captures the baseline functional, shared-infrastructure, module-specific, and non-functional requirements for PaperForge, together with current prototype constraints, deferred scope, and open decisions.

> **Authority & Source Disclosure**: Requirements are documented using this precedence order:
>
> 1. Explicitly approved current project decisions (Phase 01 accepted foundation baseline, PF-01.1–PF-01.8).
> 2. Latest PaperForge implementation slides (`PaperForge.pdf`).
> 3. Original Group 4 CAT304 proposal (historical requirements reference; superseded wherever it conflicts with approved decisions).
> 4. Actual repository implementation inspected at accepted Phase 01 foundation code revision `4598b6622e00326079f32d976e3916773f4f601d` (`4598b66`).
>
> **Local Source Limitation**: Neither `PaperForge.pdf` nor the original Group 4 CAT304 proposal PDF is stored in this repository. Requirements derived from those documents are recorded from the project's supplied authoritative summary; no document page numbers, slide numbers, or unverified citations have been invented.
>
> **Important**: Requirement IDs (`FR-*`, `NFR-*`, `DEF-*`) are documentation and traceability identifiers only. They do **not** authorize implementing finalized API endpoints, schemas, or database tables without Phase 02 contract approval.

---

## 1. Functional Requirements Overview

PaperForge supports an educator-centered local authoring workflow across four modules:

- **Educator-in-the-loop principle**: All AI-generated examinations, marking schemes, quizzes, answers, explanations, and teaching slide decks shall remain editable drafts subject to educator review before finalization or export. Educator review does **not** require an elaborate approval-state workflow or lock mechanism.
- **Accepted requirements vs. provisional design defaults**: Requirement clauses (`FR-*`, `NFR-*`, `DEF-*`) define accepted functional/non-functional scope; foundation lead-approved Phase 02 architectural directions and provisional module defaults are recorded separately in [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md) (pending individual module-owner review and finalized schemas in `PF-02.2`–`PF-02.6`).
- **No fabricated quantitative claims**: This specification intentionally omits arbitrary generation-accuracy percentages, fixed latency SLAs, or unverified time-saving targets. Verification focuses on structural validity, contract compliance, traceability, and deterministic acceptance scenarios.

> **Status Vocabulary** (synchronized 1:1 with [Requirements Traceability Matrix](./traceability.md)):
>
> - **Implemented**: Implemented and verified in the accepted Phase 01 foundation baseline (`4598b66`, 338 passing tests across 10 files, hosted Windows/Ubuntu CI run `45856446203`, and PF-01.8 technical acceptance, subject to documented nonblocking verification boundaries).
> - **Partially implemented**: Foundation slice exists in Phase 01; remaining scope belongs to Phase 02+.
> - **Planned**: Planned for Phase 02+ with no educational implementation yet.
> - **Planned (decision pending)**: Planned for Phase 02+, with unresolved technical decisions (libraries, schemas, or taxonomy choices tracked in `DEC-001`–`DEC-007`) that must be resolved before implementation.
> - **Deferred**: Explicitly postponed beyond the initial local prototype (or marked optional/excluded).

---

## 2. Shared Infrastructure Requirements

### Application Foundation

- **`FR-FND-001` — Unified Application Shell & Connectivity Status** _(Implemented)_
  The web application shall provide a shared responsive navigation shell, a dashboard entry page, dedicated routes for all four authoring modules (`/exam`, `/quiz`, `/editor`, `/slides`), a fallback not-found page, and a live backend liveness indicator querying `GET /api/v1/health` with bounded timeout and manual retry. _(Verified via 63 web Vitest tests, hosted Windows/Ubuntu CI, and PF-01.8 real Chromium desktop `1440×900` & mobile `390×844` checks including keyboard/`Escape`/focus and offline manual-retry recovery; does not claim exhaustive cross-browser coverage.)_
- **`FR-FND-002` — Validated Backend HTTP Foundation & Integrated Local Serving** _(Implemented)_
  The backend shall validate startup environment variables (`HOST`, `PORT`, `NODE_ENV`) via Zod, expose `GET /api/v1/health` in all modes and `POST /api/v1/dev/echo` in non-production modes only, return standardized structured JSON error envelopes (`ApiErrorResponse`), and support compiled integrated single-origin serving (`pnpm start`) with `NODE_ENV=production`. _(Verified via 215 API Vitest tests, hosted Windows/Ubuntu CI, PF-01.8 integrated startup & Vite preview proxy checks, real Windows junction containment, and native Windows `Ctrl+C` shutdown on isolated ports; default-port `3000`/`5173` confirmation remains an owner check and OS-restricted filesystem-link variants remain deferred where unsupported/unpermitted.)_
- **`FR-FND-003` — Compiled Shared Contract Package** _(Partially implemented)_
  Cross-workspace request, response, and domain schemas shall be defined as Zod schemas in `@paperforge/shared`, compiled to `dist/index.js` and `dist/index.d.ts`, consumed via the single `"@paperforge/shared"` entry point, and validated at runtime on both frontend and backend boundaries. _(Infrastructure contracts, `PF-02.2` [SourceDocument Contract](../contracts/source-document.md), `PF-02.3` [PortableContent](../contracts/portable-content.md) & [Assessment Foundation](../contracts/assessment-foundation.md), `PF-02.4` [Examination Domain Contract](../contracts/exam-domain.md), `PF-02.5` [Quiz Domain Contract](../contracts/quiz-domain.md), and `PF-02.6` [Slide Deck Domain Contract](../contracts/slide-domain.md) independently technically accepted with individual module-owner review pending; backend-local `PF-02.7` [Service Interfaces](../contracts/service-interfaces.md) technically accepted in `PF-02.7-R1-V` (`OBS-P02-019`–`021` closed); canonical `AssessmentSchema` union (`106` runtime exports in `@paperforge/shared`) and [Phase 02 Handover Guide](../development/phase-02-handover.md) technically accepted in `PF-02.8-R1-V` (`OBS-P02-022`–`024` closed; module-owner review, remote publication, and future feature DTOs remain pending).)_

### Shared Document Ingestion Boundary

- **`FR-SRC-001` — Common Text-Based Document Ingestion (`SourceDocument`)** _(Planned (decision pending))_
  The backend shall provide one shared ingestion pipeline accepting text-based `PDF`, `DOCX`, and `PPTX` documents and producing a normalized `SourceDocument` representation consumed by Modules 1, 2, and 4. Conceptually, `SourceDocument` carries ordered content segments, available provenance metadata (such as document metadata and page/slide/section references), and processing warnings. Document extraction is strictly separate from Module 1 examination blueprint interpretation. _(`SourceDocument` Zod contract and reference utility independently technically accepted in `PF-02.2-C` / `R1` with module-owner review pending — see [SourceDocument Contract](../contracts/source-document.md); backend-local `DocumentExtractor` interface and pure `resolveSourceContext` helper technically accepted in `PF-02.7-R1-V` (`OBS-P02-019`–`021` closed; module-owner review pending) — see [Backend Service Interfaces](../contracts/service-interfaces.md); extraction library selection and parser implementation planned for Phase 04 under `DEC-002`.)_
- **`FR-SRC-002` — Transparent Extraction Gap Reporting** _(Planned)_
  Document ingestion shall recover supported readable text, preserve available source traceability, and explicitly surface processing warnings when pages, slides, embedded media, or formatting elements cannot be extracted, rather than silently inventing missing content.

### Shared AI Provider & Local Persistence

- **`FR-AI-001` — Shared AI-Provider Abstraction (Mock-First)** _(Planned (decision pending))_
  All AI-assisted authoring modules (Modules 1, 2, and 4) shall invoke one centrally coordinated backend AI-provider abstraction. The system shall implement a deterministic mock AI provider first, followed by controlled evaluation of eligible Gemini API free-tier models using non-confidential fixtures before real-provider adoption. _(Backend-local domain-typed service interfaces and deterministic `createServiceFixtures()` factory technically accepted in `PF-02.7-R1-V` (`OBS-P02-019`–`021` closed; module-owner review pending) — see [Backend Service Interfaces](../contracts/service-interfaces.md); operational `AI_PROVIDER=mock` and controlled Gemini evaluation remain planned for Phase 05 under `DEC-003`.)_
- **`FR-AI-002` — Runtime AI Output Validation & Editable Drafts** _(Planned)_
  Every structured payload produced by an AI provider (mock or real) shall be validated at runtime against `@paperforge/shared` Zod schemas before returning to the frontend or persisting, returning structured errors on invalid output and keeping valid outputs editable and subject to educator review. _(Layered adapter schema parsing, `ServiceError`, and mandatory future generated-provenance validation documented and technically accepted in `PF-02.7-R1-V`; operational AI adapters and orchestration remain unimplemented.)_
- **`FR-DATA-001` — Local SQLite Persistence & Private `.data/` Storage** _(Planned (decision pending))_
  The backend shall persist drafts, blueprints, assessments, slide decks, and source metadata in a local SQLite database and store uploaded/generated private files under repository-root `.data/` (resolving future `DATA_DIR` consistently relative to the repository root and strictly outside publicly served web directories). Backend infrastructure source code belongs under `apps/api/src/{services,infrastructure}/`, whereas runtime data belongs under private `.data/`. _(SQLite driver/ORM, `.data/` layout, and `OBS-001` sidecar review planned for Phase 03 under `DEC-001`.)_

---

## 3. Module-Specific Functional Requirements

### Module 1 — Exam Question Paper Generator

- **`FR-EXAM-001` — Reference Document & Syllabus Inputs** _(Planned)_
  Module 1 shall accept instructional source materials (syllabuses, lecture notes, readings — providing educational grounding) and optional past-year examination reference papers (providing structural references, with educator-authored blueprints supported as an alternative) through the shared `SourceDocument` ingestion boundary.
- **`FR-EXAM-002` — Flexible Past-Year Blueprint Extraction** _(Planned (decision pending))_
  Module 1 shall extract an editable structural examination blueprint from an optional past-year examination paper, capturing section hierarchy, question/subquestion structures, and mark distributions without hardcoding institutional assumptions such as fixed Sections A/B/C, fixed question counts, or fixed total marks. Blueprint interpretation is a Module 1 responsibility separate from shared document extraction (`FR-SRC-001`). _(`ExamBlueprintCandidate` and `ExamBlueprint` contracts technically accepted in `PF-02.4-D` / `PF-02.4-R1-V` with Module 3 owner review pending — see [Examination Domain Contract](../contracts/exam-domain.md); extraction strategy and service implementation remain open under `DEC-004`.)_
- **`FR-EXAM-003` — Educator Blueprint Review & Confirmation** _(Planned)_
  Module 1 shall allow educators to review (with relevant extraction warnings visible) and, where necessary, adjust an extracted or educator-authored examination blueprint (sections, question counts, subquestions, and mark allocations), and shall require confirmation of a valid blueprint before examination generation; adjustment is not required when the blueprint is already correct. _(Separate `ExamBlueprintCandidate` and `ExamBlueprint` schemas technically accepted in `PF-02.4-D` / `PF-02.4-R1-V`; educator review UI and confirmation workflow remain unimplemented.)_
- **`FR-EXAM-004` — Source-Grounded Examination Generation** _(Planned (decision pending))_
  Module 1 shall generate a structured examination draft grounded in ingested instructional source materials, the educator-confirmed blueprint, and selected difficulty configuration via the shared AI-provider abstraction. _(`ExamBlueprint` and `ExamAssessment` contracts technically accepted in `PF-02.4-D` / `PF-02.4-R1-V`; AI generation workflow and operational decisions remain open under `DEC-003`/`DEC-004`.)_
- **`FR-EXAM-005` — Draft Marking Schemes, Model Answers & Rubrics** _(Planned)_
  Module 1 shall generate paired draft marking schemes, model answers, and rubric guidance aligned to each generated question and mark allocation. _(`ExamMarkingGuidance` descriptive/criteria contracts technically accepted in `PF-02.4-D` / `PF-02.4-R1-V`; generation workflow remains unimplemented.)_
- **`FR-EXAM-006` — Individual-Question Regeneration** _(Planned)_
  Module 1 shall allow the educator to regenerate an individual question (atomically updating its question content and paired marking guidance while validating before replacement) without discarding or overwriting unselected questions in the draft. _(Pure `replaceExamLeafQuestion` utility technically accepted in `PF-02.4-D` / `PF-02.4-R1-V`; AI regeneration service and UI remain unimplemented.)_
- **`FR-EXAM-007` — Structural & Mark-Total Validation** _(Planned)_
  Module 1 shall deterministically validate that generated and regenerated examination drafts maintain consistent question/subquestion counts and accurate section and total mark sums against the confirmed blueprint. Blueprint constraints govern generation and regeneration; intentional later modifications in Module 3 are permitted without falsely claiming continued conformity to the original blueprint. _(Pure `calculateExamBlueprintMarks`, `calculateExamAssessmentMarks`, and `checkExamBlueprintConformity` utilities technically accepted in `PF-02.4-D` / `PF-02.4-R1-V`; backend/UI integration remains unimplemented.)_
- **`FR-EXAM-008` — Structured Draft Transfer to Module 3** _(Planned (decision pending))_
  Module 1 shall transfer structured examination drafts (including questions, subquestions, marks, and marking scheme/rubric data) to Module 3 via the canonical assessment family for unified editing and export. _(`ExamAssessment` contract technically accepted in `PF-02.4-D` / `PF-02.4-R1-V` with Module 3 owner review pending; persistence and handoff workflow remain open under `DEC-001`/`DEC-004`/`DEC-006`.)_

See [Module 1 Specification](../modules/01-exam-generator.md) for full workflow, provisional design defaults, scenarios, and open decisions.

### Module 2 — Interactive Source-Based Quiz Generator

- **`FR-QUIZ-001` — Source-Grounded Quiz Generation** _(Planned)_
  Module 2 shall generate formative quiz drafts grounded in educator-provided instructional materials ingested via the shared `SourceDocument` pipeline as an educator authoring workflow (not student quiz sessions or LMS delivery). _(`QuizGenerationConfig` source-reference requirement and `QuizAssessment` provenance contracts technically accepted in `PF-02.5-D` — see [Quiz Domain Contract](../contracts/quiz-domain.md); ingestion and AI generation workflows remain unimplemented.)_
- **`FR-QUIZ-002` — Proposal-Supported Question Type Candidates** _(Planned (decision pending))_
  Module 2 shall support generating candidate quiz question formats identified in the proposal: multiple-choice (MCQ), fill-in-the-blank, True/False, and short-answer items. _(Typed `mcq`, `trueFalse`, `fillInBlank`, and `shortAnswer` schemas technically accepted in `PF-02.5-D` with Module 2 and Module 3 owner review pending — see [Quiz Domain Contract](../contracts/quiz-domain.md); Module 2 workflow and owner alignment remain open under `DEC-005`.)_
- **`FR-QUIZ-003` — Cognitive-Level Guidance** _(Planned (decision pending))_
  Module 2 shall allow educators to specify cognitive-level guidance when configuring quiz generation. _(Bloom's Revised Taxonomy `cognitiveLevels` configuration set, item-level `cognitiveLevel`, and pure `checkQuizGenerationConformity` checks technically accepted in `PF-02.5-D`; UI controls and workflow integration remain open under `DEC-005`.)_
- **`FR-QUIZ-004` — Suggested Answers & Explanations** _(Planned)_
  Module 2 shall produce suggested answers and concise explanations for generated quiz items to support educator review and formative feedback. _(Typed answer structures, literal exact-text matching policy, and required `explanation` schemas technically accepted in `PF-02.5-D`; AI generation and review UI remain unimplemented.)_
- **`FR-QUIZ-005` — Educator Quiz Review** _(Planned)_
  Module 2 shall provide editable generated quiz drafts for educator review before handoff to Module 3 or export, without requiring an elaborate approval-state system. _(Independently valid `QuizAssessment` contract and pure `replaceQuizQuestion` selective replacement utility technically accepted in `PF-02.5-D`; item removal UI, AI regeneration service, and educator-only preview remain unimplemented.)_
- **`FR-QUIZ-006` — Structured Quiz Transfer to Module 3** _(Planned (decision pending))_
  Module 2 shall transfer structured quiz drafts (preserving question types, options, answers, explanations, and metadata) losslessly to Module 3 for unified editing and Moodle XML / assessment export. _(Canonical `QuizAssessment` contract technically accepted in `PF-02.5-D` with Module 2 and Module 3 owner review pending; persistence, handoff workflow, and Moodle export remain open under `DEC-001`/`DEC-005`/`DEC-006`.)_

See [Module 2 Specification](../modules/02-quiz-generator.md) for full workflow, provisional design defaults, scenarios, and open decisions.

### Module 3 — Unified Assessment Editor & Export Engine

- **`FR-EDIT-001` — Unified Intake of Exam & Quiz Drafts** _(Planned (decision pending))_
  Module 3 shall receive and open both structured examination drafts from Module 1 and structured quiz drafts from Module 2 in one unified editing interface. _(Common `AssessmentBase`/`QuestionBase`/`GradedQuestionBase` contracts technically accepted in `PF-02.3-D` / `R1` — see [Assessment Foundation](../contracts/assessment-foundation.md); `ExamAssessment` technically accepted in `PF-02.4-D`/`PF-02.4-R1-V`; `QuizAssessment` technically accepted in `PF-02.5-D`; canonical `AssessmentSchema` union technically accepted in `PF-02.8-R1-V` with `OBS-P02-022`–`024` closed and Module 2–3 owner review pending — supports unified contract intake only, while actual educator editing UI, persistence, and handoff workflows remain planned under `DEC-004`/`DEC-005`/`DEC-006`.)_
- **`FR-EDIT-002` — Assessment Content & Structure Editing** _(Planned (decision pending))_
  Module 3 shall allow educators to edit question structure, wording, ordering, subquestion indentation, mark allocations, and supported formatting — permitting intentional post-handoff edits beyond original exam blueprint constraints without falsely claiming continued blueprint conformity. Display numbering shall be derived from the current assessment structure and ordering while stable question identities remain independent of display numbering (without implying an independently editable question-identity field), so question-answer, rubric, and marking-scheme associations survive reordering. _([PortableContent](../contracts/portable-content.md) and hundredths mark contracts technically accepted in `PF-02.3-D` / `R1` with module-owner review pending; editor library confirmation and adapter/UI implementation pending `DEC-006`.)_
- **`FR-EDIT-003` — Mathematical Expression Support** _(Planned (decision pending))_
  Module 3 shall support authoring and rendering mathematical expressions (provisional default: LaTeX notation for inline/block math) within questions, subquestions, answers, and marking guides. _(Math rendering library confirmation pending `DEC-006`.)_
- **`FR-EDIT-004` — Printable A4 Preview** _(Planned)_
  Module 3 shall provide an A4 layout preview so educators can inspect printable formatting and pagination before exporting examination documents.
- **`FR-EDIT-005` — Answer, Mark & Rubric Data Preservation** _(Planned)_
  Module 3 shall preserve answer keys, mark distributions, explanations, rubric/marking-scheme metadata, and available source references in the underlying structured assessment model across editing and export operations. Available source references shall survive editing unless deliberately changed or removed, without implying that educator-modified content remains factually verified against the original source. _(Canonical `ExamAssessment` and `QuizAssessment` contracts preserve paired answers, marks, explanations, marking guidance, and source references independently of display order; editor save/export workflows remain unimplemented.)_
- **`FR-EDIT-006` — Examination PDF Export** _(Planned (decision pending))_
  Module 3 shall export finalized examination documents to printable PDF format (provisional default: separate examination paper and marking scheme export views). _(PDF export tooling confirmation pending `DEC-006`.)_
- **`FR-EDIT-007` — Quiz Moodle XML Export** _(Planned (decision pending))_
  Module 3 shall export supported quiz drafts to valid Moodle XML format and explicitly report any unsupported export constructs rather than silently dropping or corrupting data. _(Canonical `QuizAssessment` contract technically accepted in `PF-02.5-D` and candidate Moodle compatibility boundaries documented in [Quiz Domain Contract](../contracts/quiz-domain.md); XML writer selection, serializer implementation, and live Moodle import verification remain open under `DEC-006`.)_
- **`FR-EDIT-008` — Optional Assessment DOCX Export** _(Deferred)_
  Module 3 may optionally support exporting assessments to DOCX format, contingent on later-phase implementation capacity and verification.

See [Module 3 Specification](../modules/03-assessment-editor.md) for full workflow, provisional design defaults, scenarios, and open decisions.

### Module 4 — Modular Slide Deck Generator

- **`FR-SLIDE-001` — Source-Grounded Slide Outline & Deck Generation** _(Planned (decision pending))_
  Module 4 shall generate separate structured slide outlines and modular teaching slide deck drafts grounded in `SourceDocument` instructional inputs via the shared AI-provider abstraction. _(`SlideGenerationConfig`, `SlideOutline`, `SlideDeck`, and pure `checkSlideOutlineConformity` contracts technically accepted in `PF-02.6-D` with Module 4 owner review pending — see [Slide Deck Domain Contract](../contracts/slide-domain.md); ingestion, AI orchestration, and rendering decisions remain open under `DEC-002`/`DEC-003`/`DEC-007`.)_
- **`FR-SLIDE-002` — Common-Model Presentation Preview** _(Planned (decision pending))_
  Module 4 shall display a browser presentation preview derived from the same canonical validated slide deck representation used to generate the exported PPTX. _(Canonical `SlideDeck` contract with explicit `"16:9"`, controlled `SlideThemeId`, four discriminated layouts, math-free `SlideContent`, and plain `speakerNotes` technically accepted in `PF-02.6-D`; preview renderer, concrete themes, and cross-view fidelity remain open under `DEC-007`.)_
- **`FR-SLIDE-003` — Selective Slide/Section Editing & Regeneration** _(Planned)_
  Module 4 shall allow educators to edit or regenerate selected slides or sections of PaperForge-created slide decks (validating replacement content before applying and keeping the original saved deck unchanged on failure) while preserving all unselected slides intact. _(Pure `replaceSlide` and `replaceSlideSection` immutable replacement utilities technically accepted in `PF-02.6-D`; AI regeneration service, editor UI, and persistence transactions remain unimplemented.)_
- **`FR-SLIDE-004` — Educator Deck Review** _(Planned)_
  Module 4 shall keep generated slide outlines and slide decks editable and subject to educator review prior to export without requiring an elaborate approval-state system. _(Separate `SlideOutline` and independently valid `SlideDeck` contracts with zero approval-state flags technically accepted in `PF-02.6-D`; educator review UI and workflow remain unimplemented.)_
- **`FR-SLIDE-005` — PPTX Export** _(Planned (decision pending))_
  Module 4 shall export the saved structured slide representation to PPTX format for classroom presentation and instructor customization. _(Canonical `SlideDeck` export contract technically accepted in `PF-02.6-D` and candidate `PptxGenJS` boundaries documented in [Slide Deck Domain Contract](../contracts/slide-domain.md); final PPTX library selection, actual export generation, native PowerPoint editability, speaker-note fidelity, and PowerPoint/LibreOffice compatibility verification remain open under `DEC-007`.)_

See [Module 4 Specification](../modules/04-slide-generator.md) for full workflow, provisional design defaults, scenarios, and open decisions.

---

## 4. Non-Functional Requirements

### Security & Privacy

- **`NFR-SEC-001` — Local Loopback & HTTP Boundary Hardening** _(Implemented)_
  Local servers shall bind to `127.0.0.1` by default; `@paperforge/api` shall reject non-loopback `HOST` values during the local-only prototype to reduce accidental network exposure risk (loopback binding reduces exposure risk but does not constitute complete security). Browser API calls shall use normalized same-origin `/api` paths with `redirect: "error"`. Integrated static serving shall verify the physical `apps/web/dist` root, reject symlinks/junctions, and return sanitized JSON errors without leaking internal stack traces or unsafe headers. _(Verified via automated tests on Windows/Ubuntu CI and PF-01.8 real Windows junction containment; remaining OS-restricted filesystem-link variants are deferred where the operating system does not support or permit their creation.)_
- **`NFR-SEC-002` — Private File & Secret Isolation** _(Partially implemented)_
  Uploaded documents, SQLite databases, temporary exports, and `.env` secrets shall remain outside version control and outside publicly served static directories. Future upload handlers shall validate file type, size, and safe storage containment inside `.data/`.
- **`NFR-PRV-001` — Local-Only Privacy Boundary & Non-Confidential AI Evaluation** _(Partially implemented)_
  During the prototype stage, PaperForge operates locally on one machine without multi-user remote access. Any external AI provider evaluation (such as Gemini API free-tier testing) shall use non-confidential synthetic fixtures only until external data-handling rules are reviewed.

### Reliability & Verification

- **`NFR-REL-001` — Supervised Local Lifecycle & Explicit Startup Failure Handling** _(Implemented)_
  Development orchestration (`pnpm dev`) shall verify backend IPC readiness within bounded startup deadlines, fail explicitly on initial startup errors, recover automatically on post-readiness source-edit failures, and close listeners on shutdown or supervisor IPC loss. Integrated `pnpm start` shall fail explicitly if `apps/web/dist/index.html` is missing rather than silently serving stale or missing builds. _(Verified via 26 supervisor/lifecycle tests passing on hosted Windows & Ubuntu CI, fresh Windows clone checks, and PF-01.8 native Windows `Ctrl+C` shutdown for both `pnpm dev` and `pnpm start` on isolated ports with confirmed process termination and listener release; default-port `3000`/`5173` confirmation remains an owner check.)_
- **`NFR-REL-002` — Automated Multi-Workspace Verification** _(Implemented)_
  All workspaces shall maintain strict TypeScript compilation (`pnpm typecheck`), Vitest test suites (`pnpm test`), dependency-ordered builds (`pnpm build`), Prettier formatting (`pnpm format:check`), ESLint linting (`pnpm lint`), unified fail-fast `pnpm check`, and cross-platform CI (`.github/workflows/ci.yml`). _(Verified via fresh-clone Windows `pnpm check` and hosted GitHub Actions CI run `45856446203` passing on both `windows-latest` and `ubuntu-latest` for commit `4598b66` with 338 passing tests across 10 files.)_

### Usability & Maintainability

- **`NFR-USA-001` — Accessible Educator UI & Explicit Capability Status** _(Partially implemented)_
  The web UI shall provide responsive desktop and accessible mobile navigation, clear loading/empty/error states, graceful degradation when the local backend is offline, and explicit distinction between active features and under-development placeholders. _(Foundation shell verified in PF-01.8 Chromium desktop `1440×900` and mobile `390×844` checks; Phase 02 module UIs remain planned.)_
- **`NFR-MNT-001` — Modular Monolith Maintainability & Supply-Chain Policy** _(Implemented)_
  Code shall respect documented frontend, backend, and shared boundaries, prohibit cross-feature private imports and duplicated shared services, use strict ESM TypeScript, preserve exact dependency pins in one root `pnpm-lock.yaml`, and preserve `allowBuilds: { esbuild: false }`.

---

## 5. Current Prototype Constraints

- **Implemented foundation only**: The 338 passing tests (60 shared, 215 API, 63 web) verify infrastructure contracts, HTTP middleware, environment validation, frontend shell/API client, static containment, and dev supervision — **not** educational authoring functionality.
- **Single-machine local execution & security boundary**: Loopback-only (`127.0.0.1`) binding reduces accidental network exposure risk for this single-user prototype, but does not constitute complete security (authentication is deferred and local same-machine processes are not isolated).
- **Nonblocking Phase 01 verification boundaries**: Phase 01 passed fresh Windows clone checks, hosted Windows/Ubuntu CI (`run 45856446203`), Chromium desktop/mobile checks, Windows junction containment, and native Windows `Ctrl+C` shutdown on isolated ports. Default-port (`3000`/`5173`) startup/shutdown confirmation remains an owner check, OS-restricted filesystem-link variants remain deferred where unsupported/unpermitted, `OBS-001` remains scheduled for Phase 03 SQLite persistence, individual teammate onboarding completion is not claimed, and Phase 01 acceptance does not claim exhaustive browser, OS, or filesystem compatibility.
- **Text-based source files first**: Initial ingestion (Phase 04 implementation; `PF-02.2` contract) targets digitally authored `PDF`, `DOCX`, and `PPTX` documents; scanned images/PDFs and diagrams are not expected to parse completely.
- **No real AI provider yet**: External LLM calls are not implemented; Phase 05 starts with a deterministic mock provider (service interfaces in `PF-02.7`).

---

## 6. Deferred or Optional Requirements

| ID        | Description                                                                                                            | Status       | Rationale                                                                                                                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DEF-001` | User authentication, multi-user accounts, RBAC, and institutional educator verification                                | **Deferred** | Out of scope for the initial local-only prototype ([ADR-0004](../architecture/decisions/0004-local-execution.md)).                                                                                                             |
| `DEF-002` | OCR for scanned PDFs/images, diagram/figure understanding, layout reconstruction, and AI-assisted document parsing     | **Deferred** | Excluded from initial production ingestion scope; independent PoC research in separate branches using synthetic/non-confidential fixtures is allowed ([ADR-0005](../architecture/decisions/0005-document-ingestion-scope.md)). |
| `DEF-003` | Lossless import and full reconstruction of arbitrary third-party PPTX decks in Module 4                                | **Deferred** | Initial sectional regeneration applies to decks created within PaperForge.                                                                                                                                                     |
| `DEF-004` | Full student-facing Learning Management System (LMS) delivery, proctoring, or student gradebook management in Module 2 | **Deferred** | Explicitly excluded from prototype scope — PaperForge is an educator authoring platform, not a student LMS.                                                                                                                    |
| `DEF-005` | Assessment DOCX export in Module 3 (`FR-EDIT-008`)                                                                     | **Deferred** | Optional capability contingent on later implementation capacity and export testing.                                                                                                                                            |

---

## 7. Open Questions Requiring Phase 02–05+ Coordination

Foundation lead-approved architectural directions and provisional module defaults are recorded in [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md) (individual module-owner review pending). The underlying decisions `DEC-001`–`DEC-007` remain **open** until finalized in their target phases:

1. **`DEC-001` (Phase 03 — Persistence tooling)**: Which SQLite driver and ORM (or query builder) will be adopted for `apps/api/src/infrastructure/database/`, and how will `.data/` layout and `OBS-001` sidecar exclusions be finalized?
2. **`DEC-002` (`PF-02.2`/`PF-02.7` contracts & Phase 04 implementation — `SourceDocument` & extractors)**: The normalized `SourceDocument` Zod contract and pure reference-validation utility were independently technically accepted in `PF-02.2-C` / `R1` ([SourceDocument Contract](../contracts/source-document.md); individual module-owner review pending), and the backend-local `DocumentExtractor` interface and pure `resolveSourceContext` helper were technically accepted in `PF-02.7-R1-V` (`OBS-P02-019`–`021` closed; module-owner review pending; [Backend Service Interfaces](../contracts/service-interfaces.md)). Remaining open items: module-owner review and which extraction library combination (`unpdf`, `Mammoth`, `MarkItDown`, or Node-native alternatives, Phase 04) will pass fixture benchmarks (including an explicit cross-platform Python architectural review if `MarkItDown` is considered).
3. **`DEC-003` (`PF-02.7` interfaces / Phase 05 implementation — AI abstraction & Gemini evaluation)**: Backend-local domain-typed service interfaces (`ExamBlueprintExtractor`, `ExamGenerationService`, `QuizGenerationService`, `SlideGenerationService`), `ServiceError`, and deterministic `createServiceFixtures()` factory were technically accepted in `PF-02.7-R1-V` (`OBS-P02-019`–`021` closed; module-owner review pending; [Backend Service Interfaces](../contracts/service-interfaces.md)). Remaining open items: operational `AI_PROVIDER=mock` implementation, internal structured-output/prompt strategy, and eligible Gemini API free-tier model(s) (Phase 05) selected after non-confidential fixture benchmarking.
4. **`DEC-004` (`PF-02.4` & Module 1 — blueprint & exam contracts / extraction & generation)**: Shared examination domain contracts and deterministic utilities (`ExamBlueprintCandidate`, `ExamBlueprint`, `ExamAssessment`, fixed 3-level hierarchy, exact `BigInt` aggregates, section-level optional policies, descriptive/criteria marking guidance, conformity, and selective leaf replacement) are technically accepted in `PF-02.4-D` / `PF-02.4-R1-V` ([Examination Domain Contract](../contracts/exam-domain.md); Module 3 owner review pending). Remaining open items: Module 3 owner review, past-year blueprint extraction strategy (heuristic/AI/hybrid), educator confirmation UX, AI generation orchestration, and exam API routes.
5. **`DEC-005` (`PF-02.5` & Module 2 — quiz contracts & authoring workflow)**: Shared quiz domain contracts and deterministic utilities (`QuizGenerationConfig`, typed MCQ/True-False/fill-in-the-blank/short-answer schemas, literal exact-text matching policy, `QuizAssessment`, mark calculation, generation conformity, and selective question replacement) are technically accepted in `PF-02.5-D` (`ACCEPT WITH NON-BLOCKING OBSERVATIONS`; `OBS-P02-011`–`014` documentation corrections in `PF-02.5-F`; see [Quiz Domain Contract](../contracts/quiz-domain.md)). Remaining open items: Module 2 and Module 3 owner review and alignment, Module 2 authoring/preview/regeneration UI scope, AI generation orchestration, and quiz API routes.
6. **`DEC-006` (`PF-02.3`/`PF-02.5` contracts & Module 3 implementation — editor & export stack)**: The `PortableContent` and LaTeX math Zod contract was independently technically accepted in `PF-02.3-D` / `R1` ([PortableContent Contract](../contracts/portable-content.md); Module 3 owner review pending), and the `QuizAssessment` contract and candidate Moodle compatibility boundaries were technically accepted in `PF-02.5-D` ([Quiz Domain Contract](../contracts/quiz-domain.md); Module 2 and Module 3 owner review pending). Remaining open items: confirming candidate tools (`Tiptap`, `KaTeX`, `Playwright`, and an XML writer), editor/math adapter behavior, Moodle XML serialization and live import verification, and PDF export details.
7. **`DEC-007` (`PF-02.6` contract & Module 4 implementation — slide schema & PPTX export)**: Shared slide deck domain contracts and deterministic utilities (`SlideGenerationConfig`, `SlideOutline`, `SlideDeck`, `SlideSection`, four discriminated layouts, math-free `SlideContent`, `"16:9"` aspect ratio, four semantic theme IDs, plain `speakerNotes`, outline conformity, and slide/section replacement) are technically accepted in `PF-02.6-D` (`ACCEPT WITH NON-BLOCKING OBSERVATIONS`; `OBS-P02-015`–`018` documentation corrections in `PF-02.6-F`; see [Slide Deck Domain Contract](../contracts/slide-domain.md)). Remaining open items: Module 4 owner review, concrete theme design tokens, actual rendering geometry, browser preview implementation, text-overflow diagnostics, final PPTX library selection (`PptxGenJS` candidate), actual PPTX generation, native PowerPoint editability, speaker-note fidelity, cross-view rendering consistency, and PowerPoint/LibreOffice compatibility verification.
