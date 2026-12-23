# PaperForge Architecture Overview

This document explains PaperForge's repository structure, runtime execution modes, shared infrastructure responsibilities, and conceptual data flow across its four educational modules. It explicitly distinguishes **implemented and accepted Phase 01 foundation capabilities (revision `4598b66`)**, **foundation lead-approved Phase 02 architectural directions ([ADR-0007](./decisions/0007-educational-domain-architecture.md))**, and **planned Phase 02–05+ capabilities**.

## 1. Architectural Style: Modular Monolith in a TypeScript Monorepo

PaperForge is built as a **modular monolith** inside a single `pnpm` TypeScript monorepo rather than four separate applications or microservices.

### Why a Modular Monolith?

- **Shared educator workflow**: Educators move seamlessly from source ingestion to examination or quiz generation (Modules 1 and 2) into a unified assessment editor and exporter (Module 3), or into modular slide generation (Module 4). One application shell and one backend runtime eliminate cross-service auth, deployment, and routing friction.
- **Single source of truth for contracts**: TypeScript types and Zod runtime validation schemas live in `@paperforge/shared` and are consumed by both the frontend and backend, preventing schema drift across four student developers.
- **One shared infrastructure layer**: Document ingestion, AI provider integration, SQLite persistence, and private local file storage are centralized so modules do not build four incompatible parsers, databases, or AI clients.
- **Right-sized for a four-developer local prototype**: Running one frontend dev server and one backend process keeps local setup, testing, debugging, and grading demonstrations deterministic and lightweight.

### Why Three Workspaces Instead of Four Module Applications?

The repository is organized by **runtime layer** (`apps/web`, `apps/api`, `packages/shared`) rather than by individual module repositories, while enforcing **feature-level ownership boundaries** inside `apps/web/src/features/*` and `apps/api/src/modules/*`:

| Workspace         | Package Name         | Runtime Target          | Responsibility                                                                                                                                                                                                                |
| ----------------- | -------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`        | `@paperforge/web`    | Browser (React + Vite)  | Shared application shell, dashboard, UI/feedback primitives, browser API client, and the four feature UIs (`exam`, `quiz`, `editor`, `slides`)                                                                                |
| `apps/api`        | `@paperforge/api`    | Node.js 24 LTS (Hono)   | HTTP server, environment validation, centralized error handling, compiled SPA serving, backend service contracts/fixtures (`src/services/`), future operational adapters/infrastructure, and the four backend feature modules |
| `packages/shared` | `@paperforge/shared` | Runtime-independent ESM | Compiled shared TypeScript types and Zod schemas exported through a single public entry point (`dist/index.js` and `dist/index.d.ts`)                                                                                         |

Separating by runtime layer keeps browser code strictly isolated from Node.js APIs, filesystem access, and future secrets, while keeping all four modules in one coordinated application shell and HTTP API. See [ADR-0001](./decisions/0001-modular-monolith.md) and [Module Boundaries](./module-boundaries.md).

## 2. Current vs. Planned Architecture

### Currently Implemented (Phase 01 Foundation — Accepted at `4598b66`)

- **Shared contracts (`packages/shared`)**: Infrastructure-level Zod schemas and inferred TypeScript types (`HealthResponseSchema`, `EchoRequestSchema`, `EchoResponseSchema`, `ApiErrorCodeSchema`, `ApiErrorResponseSchema`).
- **Frontend (`apps/web`)**:
  - React Router Declarative Mode shell with dashboard (`/`), source library (`/sources`), authoring routes (`/exams`, `/quizzes`, `/slides`), and a fallback not-found page. `/editor/:id` opens the corresponding assessment editor. `/login`, `/register`, and `/admin` sit outside the shell.
  - Accessible navigation shell (`AppShell`, `Sidebar`, `AppHeader`, `PageHeader`) and minimal PaperForge-owned UI and feedback primitives (`Badge`, `Button`, `Card`, `Input`, `EmptyState`, `ErrorBoundary`, `ErrorState`, `LoadingState`).
  - Browser-native `fetch` API client (`apps/web/src/lib/api/`) enforcing normalized same-origin `/api` paths, `redirect: "error"`, timeout/abort handling, and runtime Zod validation of responses.
  - Sidebar connection status polls `GET /api/v1/health` while the page is visible.
- **Backend (`apps/api`)**:
  - Hono application with `@hono/node-server` binding to loopback `127.0.0.1` (non-loopback `HOST` values are rejected).
  - Zod-validated environment configuration (`HOST`, `PORT`, `NODE_ENV`) loading optional `apps/api/.env` via native `process.loadEnvFile`.
  - `GET /api/v1/health` (all environments) and `POST /api/v1/dev/echo` (non-production only, RFC 9110 `content-type` validation).
  - Centralized structured JSON error handling (`errorHandler`, `notFoundHandler`) with sanitized error envelopes and validated header preservation (`WWW-Authenticate`, `Allow`, `Retry-After`).
  - Integrated compiled frontend serving (`apps/api/src/middleware/frontend.ts`) with physical build-root verification, symlink/junction rejection (including real Windows junction containment verified in PF-01.8; remaining OS-restricted filesystem-link variants deferred where unsupported or unpermitted), per-request regular-file containment, and RFC 9110 SPA `Accept` negotiation.
  - Development process supervisor (`apps/api/scripts/dev.mjs`) running Node.js with the `tsx` loader, verifying child IPC readiness and restarting on `apps/api/src` or `packages/shared/dist` changes. Genuine native Windows `Ctrl+C` shutdown for `pnpm dev` and `pnpm start` was verified on isolated ports in PF-01.8 (default-port `3000`/`5173` confirmation remains an owner check).
- **Quality gates & CI (PF-01.7 `613bf77` + PF-01.7-CI1 `4598b66` — approved and committed)**:
  - Root ESLint flat configuration (`eslint.config.mjs`) with static workspace/module boundary enforcement (lightweight development quality gate; see [Module Boundaries](./module-boundaries.md) for explicit enforcement scope and limitations).
  - Solution-style TypeScript editor discovery (`tsconfig.json`, `apps/web/tsconfig.json`).
  - Unified fail-fast `pnpm check` gate (`format:check` -> `lint` -> `typecheck` -> `test` -> `build`) and cross-platform GitHub Actions CI workflow (`.github/workflows/ci.yml`), passing on both `ubuntu-latest` and `windows-latest` ([run `45856446203`](https://github.com/Nazarick0912/PaperForge/actions/runs/45856446203)).
- **Verification**: 338 automated foundation tests across 10 Vitest files (60 shared, 215 API, 63 web), passing on fresh Windows clone and hosted Windows/Ubuntu CI; PF-01.8 technically approved at `4598b66`.

### Currently Implemented & Technically Accepted (`PF-02.2` — Shared `SourceDocument` Contract)

- **Shared `SourceDocument` domain contracts (`packages/shared`)**: Runtime-independent Zod schemas (`SourceDocumentSchema`, `SourceReferenceSchema`, `SourceDocumentFormatSchema`, `ExtractionStatusSchema`, `SourceLocatorSchema`, `SourceSegmentSchema`, `ExtractionWarningCodeSchema`, `ExtractionWarningSchema`), inferred TypeScript types, pure `sourceReferenceResolves` reference-resolution utility, deterministic synthetic fixtures, and automated contract tests ([`SourceDocument` Domain Contract](../contracts/source-document.md); independently technically accepted in `PF-02.2-C` with minor observations resolved in `PF-02.2-R1`; individual module-owner review for Modules 2–4 remains pending).

### Currently Implemented & Technically Accepted (`PF-02.3` — Common Assessment & Portable Content Contracts)

- **Shared portable rich-content & common assessment contracts (`packages/shared`)**: Runtime-independent `PortableContentSchema` (paragraphs, `bold`/`italic`, flat ordered/unordered lists, inline/block LaTeX math), `AssessmentBaseSchema`, ungraded `QuestionBaseSchema`, `GradedQuestionBaseSchema` (`marksHundredths`), `CognitiveLevelSchema`, `DifficultyLevelSchema`, deduplicated `SourceReferenceListSchema`, exact `parseMarkUnits`/`formatMarkUnits` utilities, synthetic fixtures, and contract tests ([`PortableContent` Contract](../contracts/portable-content.md), [Assessment Foundation Contract](../contracts/assessment-foundation.md); independently technically accepted in `PF-02.3-D` with minor documentation observation resolved in `PF-02.3-R1`; individual module-owner review for Modules 2–3 remains pending).

### Currently Implemented & Technically Accepted (`PF-02.4` — Examination Domain Contracts)

- **Shared examination domain contracts & deterministic utilities (`packages/shared`)**: Runtime-independent `ExamBlueprintCandidateSchema`, `ExamBlueprintSchema`, `ExamAssessmentSchema`, supporting fixed 3-level hierarchy, answering-policy, and marking-guidance schemas, plus pure `calculateExamBlueprintMarks`, `calculateExamAssessmentMarks`, `checkExamBlueprintConformity`, and `replaceExamLeafQuestion` utilities, synthetic fixtures, and contract tests ([Examination Domain Contract](../contracts/exam-domain.md); independently technically accepted in `PF-02.4-D` / `PF-02.4-R1-V` with observations `OBS-P02-009` and `OBS-P02-010` closed; Module 3 owner review remains pending).

### Currently Implemented & Technically Accepted (`PF-02.5` — Quiz Domain Contracts)

- **Shared quiz domain contracts & deterministic utilities (`packages/shared`)**: Runtime-independent `QuizGenerationConfigSchema`, `QuizTextMatchingPolicySchema`, typed `mcq`/`trueFalse`/`fillInBlank`/`shortAnswer` schemas, `QuizQuestionSchema`, and `QuizAssessmentSchema`, plus pure `calculateQuizAssessmentMarks`, `checkQuizGenerationConformity`, and `replaceQuizQuestion` utilities, synthetic fixtures, and contract tests ([Quiz Domain Contract](../contracts/quiz-domain.md); independently technically accepted in `PF-02.5-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS`, with documentation-only observations `OBS-P02-011`–`OBS-P02-014` corrected in `PF-02.5-F`; Module 2 and Module 3 owner review remains pending).

### Currently Implemented & Technically Accepted (`PF-02.6` — Slide Deck Domain Contracts)

- **Shared slide deck domain contracts & deterministic utilities (`packages/shared`)**: Runtime-independent `SlideGenerationConfigSchema`, `SlideOutlineSchema`, `SlideDeckSchema`, `SlideSectionSchema`, four discriminated semantic `Slide` layouts, math-free `SlideContentSchema`, `SlideAspectRatioSchema`, and `SlideThemeIdSchema`, plus pure `checkSlideOutlineConformity`, `replaceSlide`, and `replaceSlideSection` utilities, synthetic fixtures, and contract tests ([Slide Deck Domain Contract](../contracts/slide-domain.md); independently technically accepted in `PF-02.6-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS`, with documentation-only observations `OBS-P02-015`–`OBS-P02-018` corrected in `PF-02.6-F`; Module 4 owner review remains pending).

### Currently Implemented & Technically Accepted (`PF-02.7` — Backend Service Interfaces & Deterministic Fixtures)

- **Backend-local service contracts (`apps/api/src/services/`)**: Type-only backend service interfaces (`DocumentExtractor`, `ExamBlueprintExtractor`, `ExamGenerationService`, `QuizGenerationService`, `SlideGenerationService` — 5 interfaces / 10 asynchronous operations), typed `ServiceError` (7 error codes) & `ServiceCallOptions` (`AbortSignal` boundary), pure metadata-projecting `resolveSourceContext` helper, isolated deterministic `createServiceFixtures()` factory with recursively frozen `SERVICE_FIXTURE_IDS` (15 synthetic domain objects), and backend contract tests ([Backend Core Service Interfaces](../contracts/service-interfaces.md); `PF-02.7-D` returned `REQUEST CORRECTIONS`, corrected in `PF-02.7-R1`, and independently technically accepted in `PF-02.7-R1-V` as `ACCEPT` with `OBS-P02-019`–`021` closed; individual module-owner review remains pending; `@paperforge/shared` remains unchanged at `105` runtime exports).

### Currently Implemented & Technically Accepted (`PF-02.8` — Unified Assessment Integration & Module Readiness)

- **Canonical `AssessmentSchema` union & team handover**: Dedicated leaf module `packages/shared/src/schemas/assessment-union.ts` exporting `AssessmentSchema` (`z.discriminatedUnion("kind", [ExamAssessmentSchema, QuizAssessmentSchema])`) and `Assessment` type through `"@paperforge/shared"` (`106` runtime exports; `SlideDeck` excluded), shared union (`15` tests) and backend cross-layer contract integration tests (`7` tests; `1,124` total tests across `29` files), consolidated export-readiness matrix, and [Phase 02 Team Handover Guide](../development/phase-02-handover.md) (`PF-02.8` — technically accepted in `PF-02.8-R1-V` with `OBS-P02-022`–`024` closed after `PF-02.8-D` `REQUEST CORRECTIONS` and `PF-02.8-R1`; merged through [PR #2](https://github.com/Nazarick0912/PaperForge/pull/2) with hosted Windows and Ubuntu checks passing in [CI run 46444407313](https://github.com/Nazarick0912/PaperForge/actions/runs/46444407313); Module 2–4 owner ratification remains unverified).

### Phase 03 Implementation Undergoing Acceptance

- **Local persistence and private storage**: Shared SQLite repositories and file storage live under `apps/api/src/infrastructure/`. API startup migrates the database under gitignored repository-root `.data/`. See [ADR-0008](./decisions/0008-local-persistence.md).

### Phase 04 Shared Ingestion Contracts Implemented (`PF-04.2-B` — Independent Acceptance Pending)

- **Native-first hybrid ingestion contracts (`DEC-002`, `PF42-D01`–`PF42-D06`)**: [ADR-0009](./decisions/0009-hybrid-document-ingestion-contracts.md) records the approved `DEC-002` hybrid ingestion scope (superseding the initial native-text-only restriction in [ADR-0005](./decisions/0005-document-ingestion-scope.md)) and six `PF-04.2` decisions. `@paperforge/shared` adds `49` runtime exports (`155` total) for optional `SourceDocument.ingestion` (`version: 1`, 1:1 segment evidence, structured tables/equations/figures/charts, detailed PDF/DOCX/PPTX provenance, visual asset descriptors, auxiliary content, unresolved visual records, and pure `projectSourceSegmentText`/`projectSourceTableText` utilities), while `@paperforge/api` extends `resolveSourceContext()` with selected `structuredContext` and extends immutable `comparableSourceSnapshot()` without changing SQLite schema version `1` ([`SourceDocument` Contract](../contracts/source-document.md), [Service Interfaces](../contracts/service-interfaces.md)). Independent technical acceptance and Module 2–4 owner review remain pending; operational parsers, visual rendering, live Gemini multimodal extraction, physical visual asset storage, and upload routes belong to `PF-04.3` / `PF-04.4`.

### Source understanding

The API groups source evidence into passages and sections. SQLite v16 stores each [source summary](../contracts/source-document.md#13-source-library-responses) and an FTS5 index for owner-scoped search. [ADR-0012](./decisions/0012-source-understanding.md) describes versioned rebuilds and optional AI overviews. The source snapshot remains the authority for citations.

### Planned Work

Per [ADR-0007](./decisions/0007-educational-domain-architecture.md) (foundation lead-approved architectural direction; individual module-owner review pending) and [ADR-0009](./decisions/0009-hybrid-document-ingestion-contracts.md):

- **Remaining Phase 02 & `PF-04.2` governance** — Independent technical acceptance for `PF-04.2-B` and individual Module 2–4 owner ratification remain unverified. See the [Phase 02 Handover Guide](../development/phase-02-handover.md).
- **Phase 04 (`PF-04.3` / `PF-04.4`) — Operational Shared Hybrid Document Ingestion**: Implement native-first hybrid `PDF`/`DOCX`/`PPTX` extraction adapters, visual-region rendering, live multimodal visual inference, physical visual asset storage/staging under `.data/`, upload HTTP routes, ingestion job orchestration, and v2 structured table regression verification under `apps/api/src/services/documents/`.
- **Phase 05 — Shared AI-Provider Abstraction**: Operational backend AI adapters under `apps/api/src/services/ai/` (`DEC-003`) implementing the operational deterministic mock provider (`AI_PROVIDER=mock`) first, followed by controlled evaluation of eligible Gemini API free-tier models.
- **Remaining Module & Export Delivery**: Exam Studio review and DOCX export remain pending.

## 3. Execution Modes

PaperForge supports two primary integrated run modes plus two standalone modes:

```mermaid
flowchart LR
  subgraph DevMode["Development Mode (pnpm dev)"]
    SharedWatch["@paperforge/shared\ntsc --watch -> dist/"]
    ViteDev["@paperforge/web\nVite 127.0.0.1:5173"]
    ApiSup["@paperforge/api\ndev.mjs + tsx 127.0.0.1:3000"]
    SharedWatch -->|"compiled dist/"| ViteDev
    SharedWatch -->|"compiled dist/"| ApiSup
    ViteDev -->|"/api proxy"| ApiSup
  end

  subgraph ProdMode["Compiled Integrated Mode (pnpm build + pnpm start)"]
    Browser["Local Browser"]
    IntegratedApi["@paperforge/api\nNODE_ENV=production\n127.0.0.1:3000"]
    StaticDist["apps/web/dist\n(verified physical root)"]
    Browser -->|"HTTP / & /api/v1/*"| IntegratedApi
    IntegratedApi -->|"validated static assets & SPA fallback"| StaticDist
  end
```

1. **Integrated Development (`pnpm dev`)**:
   - First compiles `@paperforge/shared` so `packages/shared/dist/` exists before dependent processes start.
   - Runs three coordinated processes via `concurrently --kill-others`: `@paperforge/shared` (`tsc --watch`), `@paperforge/api` (`apps/api/scripts/dev.mjs` on `http://127.0.0.1:3000`), and `@paperforge/web` (Vite on `http://127.0.0.1:5173`, proxying `/api` to `http://127.0.0.1:3000`).
   - Browser code always requests relative `/api/...` paths so no backend host or port is hardcoded in frontend code.
2. **Compiled Integrated Local Server (`pnpm build` then `pnpm start`)**:
   - Compiles workspaces in dependency order (`@paperforge/shared` -> `@paperforge/api` -> `@paperforge/web`).
   - Starts `apps/api/dist/index.js --integrated` on `http://127.0.0.1:3000` with `NODE_ENV=production`, serving both `/api/v1/*` and compiled frontend assets from `apps/web/dist` while disabling `POST /api/v1/dev/echo`.
3. **Standalone Modes**:
   - `pnpm start:api`: Runs compiled `apps/api/dist/index.js` without static frontend serving (ordinary environment precedence).
   - `pnpm preview:web`: Starts Vite preview serving compiled `apps/web/dist` at `http://127.0.0.1:4173` for local build inspection (not production deployment). It does not start the backend automatically, but Vite `8.3.8` inherits the configured `/api` proxy to `http://127.0.0.1:3000` ([Vite `preview.proxy`](https://vite.dev/config/preview-options#preview-proxy)): the dashboard can display `Backend connected` when a separately running API returns a valid health response, or its disconnected/error state when the backend is unavailable.

See [Development Setup](../development/setup.md) for exact commands, environment precedence, and troubleshooting.

## 4. Planned Conceptual Data Flow Across Modules

The diagram below depicts the **planned** Phase 02+ educational data flow. None of these educational pipelines are implemented in Phase 01.

```mermaid
flowchart TD
  Sources["PDF / DOCX / PPTX\n(Syllabus, Notes, Past Papers)"]
  Ingest["Planned: Shared Hybrid Document Ingestion\n(apps/api/src/services/documents)"]
  SourceDoc["Common SourceDocument\n(segments, optional structured ingestion, warnings)"]
  AI["Planned: Shared AI Provider Abstraction\n(Mock first, then evaluated Gemini)"]
  Store["SQLite + Private .data/ Storage"]

  M1["Module 1: Exam Generator\nBlueprint -> Exam Draft + Marking Scheme"]
  M2["Module 2: Quiz Generator\nQuiz Draft + Answers & Explanations"]
  M3["Module 3: Unified Assessment Editor\nEdit, Math, A4 Preview -> PDF / Moodle XML"]
  M4["Module 4: Slide Deck Generator\nOutline -> Preview, Section Regen -> PPTX"]

  Sources --> Ingest
  Ingest --> SourceDoc
  SourceDoc --> M1
  SourceDoc --> M2
  SourceDoc --> M4

  AI -.-> M1
  AI -.-> M2
  AI -.-> M4

  M1 -->|"Structured Exam Draft"| M3
  M2 -->|"Structured Quiz Draft"| M3

  M1 -.-> Store
  M2 -.-> Store
  M3 -.-> Store
  M4 -.-> Store
```

### Key Architectural Integration Rules

See [ADR-0007](./decisions/0007-educational-domain-architecture.md) for the complete eight foundation lead-approved principles, provisional module design defaults, and six model-layer boundaries (domain models, API transport contracts, service interfaces, persistence models, provider-specific output, and frontend state):

- **Three domain families & stable identities**: Educational contracts are structured around **source documents**, **assessments** (exam and quiz variants), and **slides**, using stable entity IDs independent of displayed numbering and array order.
- **One common source boundary & separated blueprint interpretation**: Modules 1, 2, and 4 consume one shared `SourceDocument` (ordered segments, available provenance, extraction warnings). Document extraction and Module 1 examination blueprint interpretation are distinct responsibilities; past-year papers provide optional structural references while syllabuses and instructional materials provide educational grounding. See [ADR-0005](./decisions/0005-document-ingestion-scope.md).
- **One shared AI layer & safe selective regeneration**: Modules 1, 2, and 4 call a centrally managed AI-provider abstraction with runtime Zod validation before replacing any regenerated item or slide, preserving unrelated content and leaving saved artifacts intact on failure. See [ADR-0006](./decisions/0006-ai-provider-strategy.md).
- **Assessment convergence in Module 3 with portable content**: Modules 1 and 2 transfer structured assessment drafts into Module 3 using a minimal, portable rich-content boundary independent of editor-library internals. Blueprints remain separate from generated assessments: blueprint constraints govern generation and Module 1 regeneration, while intentional later Module 3 edits are permitted without falsely claiming continued blueprint conformity. Source references should survive editing unless deliberately changed or removed, without implying modified content remains factually verified. Module 3 does not edit slide decks.
- **Self-contained slide authoring in Module 4**: Module 4 keeps slide outlines separate from saved slide decks and drives browser preview and PPTX export from the same canonical validated deck.
- **Lightweight educator review & authoring-only quiz scope**: Quiz workflows are educator authoring workflows (not student quiz sessions or LMS delivery), and all AI-generated exams, marking schemes, quizzes, and slides remain editable drafts subject to educator review before finalization without requiring an elaborate approval-state system.

## 5. Related Documentation

- [Module Boundaries & Ownership](./module-boundaries.md)
- [Architecture Decision Records (ADRs 0001–0009)](./decisions/0001-modular-monolith.md) · [ADR-0007: Educational Domain Architecture](./decisions/0007-educational-domain-architecture.md) · [ADR-0008: Local Persistence](./decisions/0008-local-persistence.md) · [ADR-0009: Hybrid Document Ingestion Contracts](./decisions/0009-hybrid-document-ingestion-contracts.md)
- [`SourceDocument` Domain Contract (`PF-02.2` + `PF-04.2`)](../contracts/source-document.md)
- [`PortableContent` Domain Contract (`PF-02.3`)](../contracts/portable-content.md) · [Assessment & Question Foundation Contract (`PF-02.3`)](../contracts/assessment-foundation.md) · [Examination Domain Contract (`PF-02.4`)](../contracts/exam-domain.md) · [Quiz Domain Contract (`PF-02.5`)](../contracts/quiz-domain.md) · [Slide Deck Domain Contract (`PF-02.6`)](../contracts/slide-domain.md) · [Backend Core Service Interfaces (`PF-02.7`)](../contracts/service-interfaces.md)
- [System Requirements](../requirements/system-requirements.md)
- [Requirements Traceability](../requirements/traceability.md)
- [Development Setup](../development/setup.md) · [Phase 02 Handover Guide](../development/phase-02-handover.md)
- [Project Roadmap](../roadmap.md)
