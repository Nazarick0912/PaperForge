# AGENTS.md — PaperForge Canonical Engineering Instructions

This file is the single canonical repository instruction file for AI coding agents working on PaperForge. Do **not** create competing or duplicate instruction files such as `GEMINI.md`.

## 1. Instruction Discovery & Manual Fallback

- **Confirmed automatic discovery**: Confirmed in the installed Antigravity environment (documented in Antigravity's built-in `agy-customizations` rules guide — repository `AGENTS.md` files are discovered hierarchically up to the repository root as always-on rules, subject to a 24 KB per-file limit — and directly observed as loaded automatically in active PaperForge sessions).
- **Unverified behavior**: Automatic `AGENTS.md` discovery in other AI coding tools, third-party IDE extensions, CLI agents, or alternate tool versions has **not** been verified here.
- **Required manual fallback**: Whenever working in an unverified tool, starting a session outside the repository root, or when automatic discovery is uncertain, the developer must **explicitly instruct the agent to read `AGENTS.md` and the relevant architecture/module documents before editing any files**.

## 2. Starting a Task

Before editing any file, every coding agent must:

1. Read `AGENTS.md`.
2. Inspect actual repository state (`git status --short --branch`, relevant manifests, and existing files — never assume a file, export, or script exists).
3. Read the relevant architecture, handover, and module documentation ([`docs/development/phase-02-handover.md`](./docs/development/phase-02-handover.md), `docs/architecture/overview.md`, `docs/architecture/module-boundaries.md`, relevant ADRs, and the assigned specification in `docs/modules/`).
4. Understand the assigned task and its allowed scope.
5. Identify cross-module and shared-foundation integration dependencies before making edits.
6. Ask the project owner (or coordinate with the foundation lead and affected teammates) before introducing architectural, contract, or dependency changes.

## 3. Project Overview & Current Stage

PaperForge is a TypeScript modular monolith monorepo for a four-member CAT304 AI-assisted educational authoring platform:

- **Module 1 (`exam`)** — Exam Question Paper Generator ([spec](./docs/modules/01-exam-generator.md), owner also leads shared foundation coordination)
- **Module 2 (`quiz`)** — Interactive Source-Based Quiz Generator ([spec](./docs/modules/02-quiz-generator.md))
- **Module 3 (`editor`)** — Unified Assessment Editor & Export Engine ([spec](./docs/modules/03-assessment-editor.md))
- **Module 4 (`slides`)** — Modular Slide Deck Generator ([spec](./docs/modules/04-slide-generator.md))

**Implemented & Accepted (Phase 01 merged on `main` at `67c5c8e`, code revision `4598b66`; 338 foundation tests across 10 files)**: Frontend shell, dashboard, initial module routes, browser `fetch` API client, live health check, Hono backend (`127.0.0.1:3000`), Zod env validation, `GET /api/v1/health`, dev/test-only `POST /api/v1/dev/echo`, structured JSON error handling, compiled `@paperforge/shared` infrastructure contracts, dev supervision (`apps/api/scripts/dev.mjs`), compiled integrated serving (`pnpm start`, `NODE_ENV=production`), root ESLint flat config (`eslint.config.mjs`) with static import-boundary rules, solution-style TypeScript editor discovery (`tsconfig.json`, `apps/web/tsconfig.json`), unified `pnpm check` gate, and `.github/workflows/ci.yml` (passed on hosted `ubuntu-latest` and `windows-latest`, run `45856446203`).

**Recorded Architectural Direction (`PF-02.1`, committed `f983194`)**: [ADR-0007](./docs/architecture/decisions/0007-educational-domain-architecture.md) records the eight foundation lead-approved educational domain principles, six layer boundaries, provisional module design defaults (pending individual module-owner review), resolved requirements ambiguities, and incremental Phase 02 contract release sequence (`PF-02.1`–`PF-02.8`).

**Implemented & Technically Accepted (`PF-02.2`)**: Shared [`SourceDocument` contract](./docs/contracts/source-document.md) (`SourceDocumentSchema`, `SourceReferenceSchema`, supporting schemas, inferred types, pure `sourceReferenceResolves` utility, synthetic fixtures, and contract tests in `@paperforge/shared`; independently accepted in `PF-02.2-C` with minor observations resolved in `PF-02.2-R1`; individual module-owner review for Modules 2–4 remains pending).

**Implemented & Technically Accepted (`PF-02.3`)**: Shared [`PortableContent`](./docs/contracts/portable-content.md) and [Assessment & Question Foundation](./docs/contracts/assessment-foundation.md) contracts (`PortableContentSchema`, `AssessmentBaseSchema`, `QuestionBaseSchema`, `GradedQuestionBaseSchema`, `MarkUnitsSchema`, `parseMarkUnits`, `formatMarkUnits`, `CognitiveLevelSchema`, `DifficultyLevelSchema`, `SourceReferenceListSchema`, synthetic fixtures, and contract tests in `@paperforge/shared`; independently accepted in `PF-02.3-D` with minor documentation observation resolved in `PF-02.3-R1`; individual module-owner review for Modules 2–3 remains pending).

**Implemented & Technically Accepted (`PF-02.4`)**: Shared [Examination Domain Contract](./docs/contracts/exam-domain.md) (`ExamBlueprintCandidateSchema`, `ExamBlueprintSchema`, `ExamAssessmentSchema`, supporting schemas, inferred types, pure `calculateExamBlueprintMarks`, `calculateExamAssessmentMarks`, `checkExamBlueprintConformity`, and `replaceExamLeafQuestion` utilities, synthetic fixtures, and contract tests in `@paperforge/shared`; independently technically accepted in `PF-02.4-D` / `PF-02.4-R1-V` with `OBS-P02-009` and `OBS-P02-010` closed; Module 3 owner review remains pending).

**Implemented & Technically Accepted (`PF-02.5`)**: Shared [Quiz Domain Contract](./docs/contracts/quiz-domain.md) (`QuizQuestionKindSchema`, `QuizGenerationConfigSchema`, `QuizTextMatchingPolicySchema`, typed `mcq`/`trueFalse`/`fillInBlank`/`shortAnswer` schemas, `QuizQuestionSchema`, `QuizAssessmentSchema`, inferred types, pure `calculateQuizAssessmentMarks`, `checkQuizGenerationConformity`, and `replaceQuizQuestion` utilities, synthetic fixtures, and contract tests in `@paperforge/shared`; independently technically accepted in `PF-02.5-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS`, with documentation-only observations `OBS-P02-011`–`OBS-P02-014` corrected in `PF-02.5-F`; Module 2 and Module 3 owner review remains pending).

**Implemented & Technically Accepted (`PF-02.6`)**: Shared [Slide Deck Domain Contract](./docs/contracts/slide-domain.md) (`SlideGenerationConfigSchema`, `SlideOutlineSchema`, `SlideDeckSchema`, `SlideSectionSchema`, four discriminated semantic `Slide` layouts, math-free `SlideContentSchema`, `SlideAspectRatioSchema`, `SlideThemeIdSchema`, inferred types, pure `checkSlideOutlineConformity`, `replaceSlide`, and `replaceSlideSection` utilities, synthetic fixtures, and contract tests in `@paperforge/shared`; independently technically accepted in `PF-02.6-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS`, with documentation-only observations `OBS-P02-015`–`OBS-P02-018` corrected in `PF-02.6-F`; Module 4 owner review remains pending).

**Implemented & Technically Accepted (`PF-02.7`)**: Backend-local [Core Service Interfaces & Deterministic Fixtures](./docs/contracts/service-interfaces.md) under `apps/api/src/services/` (`ServiceError`, `ServiceCallOptions`, pure `resolveSourceContext` with metadata-only projection, `DocumentExtractor`, `ExamBlueprintExtractor`, `ExamGenerationService`, `QuizGenerationService`, `SlideGenerationService` — 5 interfaces / 10 operations — and isolated `createServiceFixtures()` factory with recursively frozen `SERVICE_FIXTURE_IDS` and 15 synthetic domain objects; `@paperforge/shared` remains unchanged at `105` runtime exports; `PF-02.7-D` returned `REQUEST CORRECTIONS`, corrected in `PF-02.7-R1`, and independently accepted in `PF-02.7-R1-V` as `ACCEPT` with `OBS-P02-019`–`021` closed; individual module-owner review remains pending).

**Implemented & Technically Accepted (`PF-02.8`)**: Canonical `AssessmentSchema` (`z.discriminatedUnion("kind", [ExamAssessmentSchema, QuizAssessmentSchema])`) and `Assessment` type in `packages/shared/src/schemas/assessment-union.ts` exported through `"@paperforge/shared"` (`106` runtime exports; `SlideDeck` excluded), shared union (`15` tests) and backend cross-layer contract integration tests (`7` tests; `1,124` total tests across `29` files), consolidated export-readiness matrix, and [Phase 02 Handover Guide](./docs/development/phase-02-handover.md) (`PF-02.8` — technically accepted in `PF-02.8-R1-V` with `OBS-P02-022`–`024` closed after `PF-02.8-D` `REQUEST CORRECTIONS` and `PF-02.8-R1`; Phase 02 merged through [PR #2](https://github.com/Nazarick0912/PaperForge/pull/2) at `2e21e24`. Hosted Windows and Ubuntu checks passed in [CI run 46444407313](https://github.com/Nazarick0912/PaperForge/actions/runs/46444407313). Individual Module 2–4 owner ratification remains unverified).

**Phase 03** is undergoing acceptance in [PR #3](https://github.com/Nazarick0912/PaperForge/pull/3). It implements shared `node:sqlite` repositories, transactional migrations, and private `.data/` storage (`DEC-001`, `OBS-001`). See [ADR-0008](./docs/architecture/decisions/0008-local-persistence.md).

**Implemented — Independent Re-Verification Pending (`PF-04.2-B` + `PF-04.2-R1`)**: Shared hybrid-ingestion contracts implementing approved `DEC-002` (4 December 2026; native-first hybrid ingestion of `PDF`, `DOCX`, and `PPTX`, superseding ADR-0005's initial text-only restriction) and `PF42-D01`–`PF42-D06` ([ADR-0009](./docs/architecture/decisions/0009-hybrid-document-ingestion-contracts.md)). Adds `52` runtime exports (`158` total) to `@paperforge/shared` (`SourceDocument.ingestion` v1, 1:1 `segmentEvidence`, explicit `extractionLosses` linked to zero-based canonical warnings, structured tables/equations/figures/charts with conservative math validation, detailed PDF/DOCX/PPTX provenance including PPTX `section` and conservative DOCX floating-textbox exclusion, visual asset descriptors with O(N) source-location consistency, auxiliary content, unresolved visuals, enriched disjoint UUIDs, and `projectSourceSegmentText`/`projectSourceTableText`), extends `resolveSourceContext()` with selected `structuredContext` (stripping optional `interpretation` and excluding auxiliary/unselected/sibling content), and extends `comparableSourceSnapshot()` while retaining SQLite schema version `1`. Focused `PF-04.2-R1` corrections address the seven open `PF-04.2-C` audit findings; independent re-verification (`PF-04.2-R1-V`), final technical acceptance, and Module 2–4 owner review remain pending.

**Implemented & Technically Accepted (`PF-04.4-B3`, merged via [PR #6](https://github.com/Nazarick0912/PaperForge/pull/6) at `bfd0b339`, code `29f87e52`; `1,385` tests / `43` files, `5` verifiers, `171` shared exports, SQLite schema v5)**: Native-first hybrid PDF ingestion vertical slice integrating supervised PDF extraction + verified PNG rendering (`PF-04.4-B1`), `@google/genai@3.7.0` visual extraction + SQLite v5 expenditure ledger (`PF-04.4-B2`), canonical evidence normalization (`normalizeHybridPdfDocument`), hybrid job orchestration (`runHybridPdfIngestion`), authorized HTTP upload/capabilities/PNG asset retrieval, safe MYR accounting summaries, hybrid UI (`IngestionPage` / `HybridEvidenceView`), and `pnpm verify:hybrid-ingestion`. `OBS-P044-005`–`OBS-P044-014` are independently closed; hosted Windows/Ubuntu CI passed pre-merge (`48067046473`) and post-merge (`48080773246`).

**Live Validation & Provider Schema Compatibility (`PF-04.4-C` + `PF-04.4-C-R1`–`R3`)**: `PF-04.4-C-R2` (`123bd21d`, hosted Windows/Ubuntu CI `48112290978`) is independently accepted with `OBS-P044-015`–`017` closed. Incremental live troubleshooting confirmed basic `gemini-4-hydrogen` (`v1beta`) connectivity and captured HTTP `400` `schema-complexity-rejected` on Fixture A (`2,860 ms`). `PF-04.4-C-R3` recursively strips only `maxItems` keywords from the provider-facing `buildResponseJsonSchemaV2()` wire schema (`response-v2.ts`) while keeping all structural fields/enums/nullability/object constraints, local `VisualExtractionPayloadV2Schema` + `validateVisualResponseV2Strict()` bounds, `171` shared exports, SQLite schema v5, and all other provider parameters unchanged. Live Fixture A acceptance and Fixtures B/C remain in progress.

**Implemented, review pending**: The educator workspace uses `/`, `/sources`, `/exams`, `/quizzes`, and `/slides`. Exam, Quiz, and Slide Studio use the module APIs for generation, editing, and export. Live Gemini ingestion acceptance and DOCX export remain pending.

**Implemented, review pending**: Optional OpenAI-compatible model servers support exam, quiz, blueprint and slide generation, plus independently enabled visual extraction. See [ADR-0010](./docs/architecture/decisions/0010-openai-compatible-models.md).

**Implemented, review pending**: Local accounts, session authentication, and per-user record ownership. See [ADR-0011](./docs/architecture/decisions/0011-local-accounts-and-ownership.md).

**Implemented, review pending**. SQLite v16 stores derived source readiness, overviews, and searchable passages. [ADR-0012](./docs/architecture/decisions/0012-source-understanding.md) covers rebuilds, ownership, and consent for AI overviews. Keep citations tied to the immutable source. Treat generation references as a scope. Use the issued passage packer for instructional evidence, including AI readings. Never impose a line count on the selection. Keep the Gemini exam pilot's separate wire and authorization checks.

## 4. Architecture Rules

Preserve the approved baseline in the [architecture overview](./docs/architecture/overview.md), [module boundaries](./docs/architecture/module-boundaries.md), and ADRs 0001–0009, including [educational domain architecture](./docs/architecture/decisions/0007-educational-domain-architecture.md), [local persistence](./docs/architecture/decisions/0008-local-persistence.md), and [hybrid document ingestion contracts](./docs/architecture/decisions/0009-hybrid-document-ingestion-contracts.md).

- **Approved TypeScript monorepo**: Keep the three workspaces — `apps/web` (`@paperforge/web`), `apps/api` (`@paperforge/api`), and `packages/shared` (`@paperforge/shared`) — using strict TypeScript (`6.0.3`), ESM (`"type": "module"`), Node.js 24 LTS (`>=24.22.3 <25`, reference `24.22.3`), and `pnpm` `11.29.0`.
- **Workspace & module boundaries**:
  - Frontend module code belongs in `apps/web/src/features/{exam,quiz,slides}/`. Assessment editing lives in the respective studios.
  - Backend module code belongs in `apps/api/src/modules/{exam,quiz,editor,slides}/` (namespaces `/api/v1/exams`, `/api/v1/quizzes`, `/api/v1/assessments`, and `/api/v1/slides`).
  - Shared foundation paths require review before modification. This includes `packages/shared/`, `apps/web/src/{app,components,lib/api,pages,styles,features/dashboard}/`, `apps/api/src/{app.ts,index.ts,config,middleware,routes,services,infrastructure}`, and root config.
- **Single public shared entry point**: Import shared schemas and types exclusively from `"@paperforge/shared"` (compiled `packages/shared/dist/index.js` + `dist/index.d.ts`). Never import from `packages/shared/src/*`, private `dist/*` subpaths, or custom cross-workspace path aliases. Keep `packages/shared` strictly browser-safe and runtime-independent.
- **No cross-workspace or cross-feature private imports**: Do not import another workspace's private source files or another module's internal files.
- **No duplicate contracts or shared services**: Do not duplicate domain/transport schemas in `apps/web` or `apps/api`. Do not build separate document parsers, SQLite databases, AI provider clients, or competing assessment export pipelines inside individual modules.
- **Browser vs. server isolation**: Keep backend-only logic, server filesystem paths, database internals, and secrets strictly out of `apps/web`.
- **Runtime validation**: Validate all untrusted inputs (HTTP bodies, headers, environment variables, future file uploads) and all AI outputs (mock or real) at runtime with Zod.
- **Relative browser API URLs**: Route all browser HTTP requests through `apps/web/src/lib/api/` using normalized same-origin `/api/...` paths with `redirect: "error"`. Never hardcode backend hosts or ports into frontend features.
- **Local-only & private file containment**: Keep default bindings on `127.0.0.1` (`@paperforge/api` rejects non-loopback `HOST` values to reduce accidental network exposure risk; loopback binding does not constitute complete security). Keep uploaded documents, SQLite databases, and generated private files under gitignored repository-root `.data/` and strictly outside publicly served static directories (`apps/web/dist`).

## 5. Dependency Rules

- Inspect `package.json` manifests before proposing any dependency change.
- Do not introduce competing frameworks or redundant libraries (preserve React + Vite + React Router Declarative Mode + Tailwind CSS v4 + Lucide React + native React state/`fetch` + Hono + Zod + Vitest + Prettier + ESLint `10.15.0` / `typescript-eslint` `8.74.0` / `eslint-plugin-react-hooks` `7.1.1`; not Biome; no `shadcn/ui`).
- Obtain explicit project approval before adding new architectural dependencies (including SQLite drivers/ORMs, document parsers such as `unpdf`/`Mammoth`/`MarkItDown`, editor/export tools such as `Tiptap`/`KaTeX`/`Playwright`/`PptxGenJS`, or AI SDKs). Note that `MarkItDown` introduces a Python dependency and requires explicit architectural review before adoption.
- When a future persistence change meets the criteria for revisiting the database tooling, bring the project owner a concrete example and a recommendation for approval. See [When to revisit database tooling](./docs/architecture/decisions/0008-local-persistence.md#when-to-revisit-database-tooling).
- Preserve exact dependency version pins and the single root `pnpm-lock.yaml`.
- Preserve package-manager security policy in `pnpm-workspace.yaml`: `allowBuilds: { esbuild: false }`.

## 6. Verification Rules

- Run relevant verification commands from actual repository manifests (see [docs/development/setup.md](./docs/development/setup.md)):
  - `pnpm check` — sequential fail-fast gate (`format:check` -> `lint` -> `typecheck` -> `test` -> `build`)
  - `pnpm lint` / `pnpm lint:fix` — ESLint checks (lightweight development quality gate, not a security boundary; static lint does not catch literal dynamic package imports, browser `.js`/`.mjs` package filters, computed dynamic imports `import(expr)`, `require(...)`, or unconfigured aliases — see [Module Boundaries](./docs/architecture/module-boundaries.md))
  - `pnpm typecheck` / `pnpm typecheck:{shared,api,web}`
  - `pnpm test` / `pnpm test:watch` / `pnpm test:{shared,api,web}`
  - `pnpm build` / `pnpm build:{shared,api,web}`
  - `pnpm format:check` / `pnpm format`
  - `pnpm dev` (integrated dev) / `pnpm start` (compiled integrated, requires `pnpm build` first)
- Always report real executed commands, exit codes, and observed outputs.
- Explicitly distinguish **passed**, **failed**, and **unverified / not run** checks.
- Never claim a feature works without supporting verification evidence.
- Never create fake scripts, placeholder passing checks, or simulated implementation metrics.

## 7. Git Rules

- Inspect branch and working-tree state before editing (`git status --short --branch`, `git rev-parse HEAD`).
- Preserve unrelated team changes and report any unexpected modifications immediately.
- **Never stage, commit, push, merge, reset, or switch Git branches without explicit user authorization.**
- **Milestone-oriented commit strategy**:
  - Use one consolidated Conventional Commit per coherent implementation task by default.
  - Major implementations may use approximately 1–3 commits when distinct architectural responsibilities justify separation.
  - Use one consolidated commit per related correction round by default.
  - Include corresponding regression tests and documentation in the same functional commit rather than creating separate doc-only or micro-commits.
  - Focused validations during implementation do not require intermediate checkpoint commits.
  - Commit counts are guidelines, not quotas.
  - Independent verification produces zero commits.
  - Existing explicit authorization requirements for Git operations remain in force.
- Report exact created/modified files and a proposed Conventional Commit message upon completing a task.
- Never silently include generated build outputs (`dist/`), `.env` files, secrets, confidential university documents, SQLite databases, or runtime files under `.data/`.

## 8. Scope Rules

- Work strictly on the assigned module or approved infrastructure task.
- Do not implement later-phase educational functionality, upload pipelines, databases, or AI integrations without approval.
- Do not invent finalized Phase 02 contracts, HTTP endpoints, payload shapes, or database tables that have not been approved.
- Record architectural uncertainties and open decisions rather than silently making incompatible assumptions.

## 9. Documentation Index

- Entry point: [README.md](./README.md) · Collaboration: [CONTRIBUTING.md](./CONTRIBUTING.md)
- Architecture: [Overview](./docs/architecture/overview.md) · [Module Boundaries](./docs/architecture/module-boundaries.md) · [ADR-0001 (Modular Monolith)](./docs/architecture/decisions/0001-modular-monolith.md) · [ADR-0007 (Educational Domain)](./docs/architecture/decisions/0007-educational-domain-architecture.md) · [ADR-0008 (Local Persistence)](./docs/architecture/decisions/0008-local-persistence.md) · [ADR-0009 (Hybrid Ingestion Contracts)](./docs/architecture/decisions/0009-hybrid-document-ingestion-contracts.md)
- Contracts: [`SourceDocument` (`PF-02.2` + `PF-04.2`)](./docs/contracts/source-document.md) · [`PortableContent` (`PF-02.3`)](./docs/contracts/portable-content.md) · [Assessment Foundation (`PF-02.3`)](./docs/contracts/assessment-foundation.md) · [Examination Domain (`PF-02.4`)](./docs/contracts/exam-domain.md) · [Quiz Domain (`PF-02.5`)](./docs/contracts/quiz-domain.md) · [Slide Deck Domain (`PF-02.6`)](./docs/contracts/slide-domain.md) · [Backend Service Interfaces (`PF-02.7` + `PF-04.2`)](./docs/contracts/service-interfaces.md)
- Requirements: [System Requirements](./docs/requirements/system-requirements.md) · [Traceability Matrix](./docs/requirements/traceability.md)
- Module Specs: [Module 1](./docs/modules/01-exam-generator.md) · [Module 2](./docs/modules/02-quiz-generator.md) · [Module 3](./docs/modules/03-assessment-editor.md) · [Module 4](./docs/modules/04-slide-generator.md)
- Setup & Planning: [Development Setup](./docs/development/setup.md) · [Phase 02 Handover Guide](./docs/development/phase-02-handover.md) · [Roadmap & Deferred Observations](./docs/roadmap.md)
- Model servers: [ADR-0010](./docs/architecture/decisions/0010-openai-compatible-models.md) · [OpenAI-compatible setup](./docs/development/openai-compatible-models.md)
