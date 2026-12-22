# PaperForge

PaperForge is an AI-assisted educational authoring platform for a four-member CAT304 university software engineering project, structured as a TypeScript modular monolith monorepo.

## Modules

1. **Module 1 — Exam Question Paper Generator**: Extract editable blueprints from past-year papers, generate source-grounded exams and draft marking schemes, regenerate individual questions, and transfer drafts to Module 3. ([Specification](./docs/modules/01-exam-generator.md))
2. **Module 2 — Interactive Source-Based Quiz Generator**: Generate formative quizzes with cognitive-level guidance, suggested answers, and explanations from instructional sources, and transfer drafts to Module 3. ([Specification](./docs/modules/02-quiz-generator.md))
3. **Module 3 — Unified Assessment Editor & Export Engine**: Edit exam and quiz drafts with mathematical expressions, inspect A4 print preview, preserve answer/rubric data, and export PDF and Moodle XML. ([Specification](./docs/modules/03-assessment-editor.md))
4. **Module 4 — Modular Slide Deck Generator**: Generate structured teaching slide outlines and decks, preview presentations, selectively regenerate slides/sections of PaperForge decks, and export PPTX. ([Specification](./docs/modules/04-slide-generator.md))

## Current Implementation Status

Phase 01 is complete and merged on `main` (`67c5c8e`, accepted foundation code revision `4598b66`). Phase 02 was technically accepted and merged through [PR #2](https://github.com/Nazarick0912/PaperForge/pull/2) at `2e21e24`. Hosted Windows and Ubuntu checks passed on the Phase 02 PR. Individual Module 2–4 owner ratification remains unverified. [CI run 46444407313](https://github.com/Nazarick0912/PaperForge/actions/runs/46444407313)

Phase 03 persistence and private storage are implemented on [PR #3](https://github.com/Nazarick0912/PaperForge/pull/3) and undergoing acceptance. The [Phase 02 Handover Guide](./docs/development/phase-02-handover.md) records the foundation release and remaining module work.

- **Implemented & Accepted (Foundation Code Revision `4598b66`)**:
  - Frontend application shell, dashboard, accessible mobile navigation, shared UI/feedback primitives, and four module placeholder routes (`/exam`, `/quiz`, `/editor`, `/slides`), verified in real Chromium (`1440×900` desktop and `390×844` mobile) for navigation, keyboard/`Escape`/focus behavior, and backend offline/manual-retry recovery.
  - Browser-native `fetch` API client (`apps/web/src/lib/api/`) with strict same-origin `/api` path validation, `redirect: "error"`, synchronous-preparation abort handling, runtime Zod validation, and live dashboard health status (`GET /api/v1/health`) with manual retry.
  - Hono backend HTTP foundation (`apps/api`) with Zod environment validation, loopback-only binding (`127.0.0.1`), `GET /api/v1/health`, dev/test-only `POST /api/v1/dev/echo`, centralized structured JSON errors (including RFC 9110 rolling-window RFC 850 dates), dev supervision (`apps/api/scripts/dev.mjs`), and compiled integrated SPA serving (`NODE_ENV=production`, dev echo disabled) with physical build-root containment (including real Windows junction containment verification) and parameter-aware RFC 9110 `Accept` negotiation. Genuine native Windows `Ctrl+C` shutdown was verified for both `pnpm dev` and `pnpm start` on isolated ports with confirmed process termination and listener release.
  - Compiled `@paperforge/shared` infrastructure contracts (`HealthResponse`, `EchoRequest`/`EchoResponse`, `ApiErrorCode`/`ApiErrorResponse`).
  - Root ESLint flat configuration (`eslint.config.mjs`) with static workspace/module import boundary enforcement, solution-style TypeScript editor discovery (`tsconfig.json`, `apps/web/tsconfig.json`), unified `pnpm check` quality gate, and GitHub Actions CI workflow (`.github/workflows/ci.yml`), which passed `pnpm install --frozen-lockfile` and `pnpm check` on both `windows-latest` and `ubuntu-latest` ([run `45856446203`](https://github.com/Nazarick0912/PaperForge/actions/runs/45856446203)).
  - 338 automated Vitest foundation tests across 10 files (60 shared, 215 API, 63 web), also verified from a fresh Windows clone with Node.js `24.22.3` and `pnpm` `11.29.0`.
- **Implemented & Technically Accepted (`PF-02.2` — Shared `SourceDocument` Contract)**:
  - Shared [`SourceDocument` domain contract](./docs/contracts/source-document.md) (`SourceDocumentSchema`, `SourceReferenceSchema`, supporting schemas, inferred types, pure `sourceReferenceResolves` utility, synthetic fixtures, and contract tests in `@paperforge/shared`; independently accepted in `PF-02.2-C` with minor observations resolved in `PF-02.2-R1`; individual module-owner review for Modules 2–4 remains pending).
- **Implemented & Technically Accepted (`PF-02.3` — Common Assessment & Portable Content Contracts)**:
  - Shared [`PortableContent`](./docs/contracts/portable-content.md) and [Assessment & Question Foundation](./docs/contracts/assessment-foundation.md) contracts (`PortableContentSchema`, `AssessmentBaseSchema`, `QuestionBaseSchema`, `GradedQuestionBaseSchema`, `MarkUnitsSchema`, `parseMarkUnits`, `formatMarkUnits`, `CognitiveLevelSchema`, `DifficultyLevelSchema`, `SourceReferenceListSchema`, synthetic fixtures, and contract tests in `@paperforge/shared`; independently accepted in `PF-02.3-D` with minor documentation observation resolved in `PF-02.3-R1`; individual module-owner review for Modules 2–3 remains pending).
- **Implemented & Technically Accepted (`PF-02.4` — Examination Domain Contracts)**:
  - Shared [Examination Domain Contract](./docs/contracts/exam-domain.md) (`ExamBlueprintCandidateSchema`, `ExamBlueprintSchema`, `ExamAssessmentSchema`, supporting schemas, inferred types, pure mark calculation, blueprint conformity, and selective leaf replacement utilities, synthetic fixtures, and contract tests in `@paperforge/shared`; independently technically accepted in `PF-02.4-D` / `PF-02.4-R1-V` with `OBS-P02-009` and `OBS-P02-010` closed; Module 3 owner review remains pending).
- **Implemented & Technically Accepted (`PF-02.5` — Quiz Domain Contracts)**:
  - Shared [Quiz Domain Contract](./docs/contracts/quiz-domain.md) (`QuizGenerationConfigSchema`, `QuizTextMatchingPolicySchema`, typed `mcq`/`trueFalse`/`fillInBlank`/`shortAnswer` schemas, `QuizQuestionSchema`, `QuizAssessmentSchema`, inferred types, pure mark calculation, generation conformity, and selective question replacement utilities, synthetic fixtures, and contract tests in `@paperforge/shared`; independently technically accepted in `PF-02.5-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS`, with documentation-only observations `OBS-P02-011`–`OBS-P02-014` corrected in `PF-02.5-F`; Module 2 and Module 3 owner review remains pending).
- **Implemented & Technically Accepted (`PF-02.6` — Slide Deck Domain Contracts)**:
  - Shared [Slide Deck Domain Contract](./docs/contracts/slide-domain.md) (`SlideGenerationConfigSchema`, `SlideOutlineSchema`, `SlideDeckSchema`, `SlideSectionSchema`, four discriminated semantic `Slide` layouts, math-free `SlideContentSchema`, `SlideAspectRatioSchema`, `SlideThemeIdSchema`, inferred types, pure outline conformity, individual slide replacement, and complete section replacement utilities, synthetic fixtures, and contract tests in `@paperforge/shared`; independently technically accepted in `PF-02.6-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS`, with documentation-only observations `OBS-P02-015`–`OBS-P02-018` corrected in `PF-02.6-F`; Module 4 owner review remains pending).
- **Implemented & Technically Accepted (`PF-02.7` — Backend Core Service Interfaces & Deterministic Fixtures)**:
  - Backend-local [Core Service Interfaces & Deterministic Fixtures](./docs/contracts/service-interfaces.md) under `apps/api/src/services/` (`ServiceError`, `ServiceCallOptions`, pure `resolveSourceContext` with metadata-only projection, `DocumentExtractor`, `ExamBlueprintExtractor`, `ExamGenerationService`, `QuizGenerationService`, `SlideGenerationService`, and isolated `createServiceFixtures()` factory with recursively frozen `SERVICE_FIXTURE_IDS`; `@paperforge/shared` unchanged at `105` runtime exports; `PF-02.7-D` `REQUEST CORRECTIONS` resolved in `PF-02.7-R1` and independently accepted in `PF-02.7-R1-V` with `OBS-P02-019`–`021` closed; module-owner review pending; operational parsers and `AI_PROVIDER=mock` remain in Phases 04–05).
- **Implemented & Technically Accepted (`PF-02.8` — Canonical Assessment Union & Team Handover)**:
  - Canonical `AssessmentSchema` (`ExamAssessmentSchema | QuizAssessmentSchema`, discriminated by `kind`) and `Assessment` type in `@paperforge/shared` (`106` runtime exports; see [Assessment Foundation Contract](./docs/contracts/assessment-foundation.md)), shared union (`15` tests) and backend cross-layer contract integration tests (`7` tests; `1,124` total tests across `29` files), and the consolidated [Phase 02 Team Handover & Export-Readiness Guide](./docs/development/phase-02-handover.md) (`PF-02.8` — technically accepted in `PF-02.8-R1-V` with `OBS-P02-022`–`024` closed after `PF-02.8-D` `REQUEST CORRECTIONS` and `PF-02.8-R1`; Module 2–4 owner ratification remains unverified).
- **Phase 03** implements shared local SQLite repositories, transactional migrations, and private `.data/` storage. Acceptance is in progress. See [ADR-0008](./docs/architecture/decisions/0008-local-persistence.md) and [Development Setup](./docs/development/setup.md).
- **Implemented — Independent Re-Verification Pending (`PF-04.2-B` + `PF-04.2-R1` — Shared Hybrid Ingestion Contracts)**: Implements approved `DEC-002` (native-first hybrid ingestion of `PDF`, `DOCX`, and `PPTX`; [ADR-0009](./docs/architecture/decisions/0009-hybrid-document-ingestion-contracts.md)) and `PF42-D01`–`PF42-D06`: optional `SourceDocument.ingestion` v1 schemas (`158` total runtime exports in `@paperforge/shared`), explicit extraction-loss classification, source-location asset consistency, PPTX speaker-note and DOCX floating-textbox isolation, conservative math-content validation, deterministic compatibility text projection (`projectSourceSegmentText`, `projectSourceTableText`), selected `structuredContext` in `resolveSourceContext()`, and extended SQLite schema-v1 immutable snapshot comparison. Independent re-verification (`PF-04.2-R1-V`), final technical acceptance, and Module 2–4 owner review remain pending.
- **Not yet implemented**:
  - Educational authoring workflows and module HTTP routes/DTOs for Modules 1–4, operational hybrid document ingestion adapters, physical visual asset storage, and ingestion UI (`PF-04.3`–`PF-04.7`), operational AI provider integration (`AI_PROVIDER=mock` or Gemini), upload processing, authentication, and final export engines (PDF, Moodle XML, DOCX, PPTX).

## Technology Stack

- **Runtime & Tooling**: Node.js 24 LTS (`>=24.22.3 <25`, reference `24.22.3`), `pnpm` `11.29.0` (single root lockfile, `allowBuilds: { esbuild: false }`), strict TypeScript (`6.0.3`), ESM (`"type": "module"`), Vitest (`5.1.1`), Prettier (`3.10.1`), ESLint (`10.15.0` with `@eslint/js` `10.0.1`, `typescript-eslint` `8.74.0`, `globals` `17.14.0`, `eslint-plugin-react-hooks` `7.1.1`), and GitHub Actions CI (`.github/workflows/ci.yml`).
- **Frontend (`@paperforge/web`)**: React (`19.3.1`), Vite (`8.3.8`), React Router (`8.5.2`, Declarative Mode), Tailwind CSS v4 (`4.3.5`), Lucide React (`1.78.0`), native React state, browser-native `fetch`.
- **Backend (`@paperforge/api`)**: Hono (`4.13.22`), `@hono/node-server` (`2.1.11`), Zod (`4.6.7`), `tsx` (`4.23.15`).
- **Shared Contracts (`@paperforge/shared`)**: Compiled Zod schemas and inferred TypeScript types exported through one public entry point (`"@paperforge/shared"`).
- **Planned Infrastructure (Phases 04–05)**: Phase 04 operational native-first hybrid `SourceDocument` ingestion (`DEC-002`, `PF-04.3`–`PF-04.7`; contracts implemented in `PF-04.2-B` + `PF-04.2-R1`) and Phase 05 mock-first AI-provider abstraction followed by controlled Gemini API free-tier evaluation (`DEC-003`).

## Repository Structure

```text
PaperForge/
├── apps/
│   ├── web/              # @paperforge/web — React + Vite frontend & feature directories
│   └── api/              # @paperforge/api — Node.js + Hono backend & reserved module boundaries
├── packages/
│   └── shared/           # @paperforge/shared — compiled shared Zod schemas & TypeScript types
├── docs/
│   ├── architecture/     # System overview, module boundaries, and ADRs 0001–0008
│   ├── contracts/        # Shared Phase 02 educational domain contract specifications
│   ├── development/      # Local setup, run modes, env precedence, and troubleshooting
│   ├── modules/          # Specifications for Modules 1–4
│   ├── requirements/     # System requirements and traceability matrix
│   └── roadmap.md        # Milestone status, Phase 02+ stages, and deferred observations
├── .data/                # Gitignored runtime directory for SQLite, source originals, and export artifacts
├── AGENTS.md             # Canonical engineering instructions for AI coding agents
└── CONTRIBUTING.md       # Lightweight 4-developer Git and collaboration workflow
```

## Prerequisites

- **Node.js**: `>=24.22.3 <25` (reference version `24.22.3`, see `.node-version`)
- **pnpm**: `11.29.0`

## Quick Start

Install dependencies against the pinned lockfile:

```bash
pnpm install --frozen-lockfile
```

### Development Mode

```bash
pnpm dev
```

Compiles `@paperforge/shared`, then launches the shared TypeScript watcher, supervised `@paperforge/api` (`http://127.0.0.1:3000`), and `@paperforge/web` (`http://127.0.0.1:5173`, proxying `/api` to `http://127.0.0.1:3000`). Open `http://127.0.0.1:5173`.

### Compiled Integrated Mode

```bash
pnpm build
pnpm start
```

Compiles all workspaces in dependency order (`@paperforge/shared` -> `@paperforge/api` -> `@paperforge/web`) and runs the single-origin integrated server at `http://127.0.0.1:3000` with `NODE_ENV=production` (serving `apps/web/dist` and `GET /api/v1/health`, with `POST /api/v1/dev/echo` disabled).

### Standalone Run URLs

- `pnpm build:api && pnpm start:api` — compiled API-only server at `http://127.0.0.1:3000` (ordinary `apps/api/.env` precedence).
- `pnpm build:web && pnpm preview:web` — Vite preview serving compiled `apps/web/dist` at `http://127.0.0.1:4173` for local build inspection (not production deployment). Does not start the backend automatically, but inherits the configured `/api` proxy to `http://127.0.0.1:3000`: the dashboard displays `Backend connected` when a separately running API returns a valid health response, or its disconnected/error state when the backend is unavailable.

See [docs/development/setup.md](./docs/development/setup.md) for all standalone scripts, environment precedence (`apps/api/.env.example`), native `Ctrl+C` shutdown, and troubleshooting.

## Quality-Check Commands

```bash
pnpm check         # Sequential fail-fast gate: format:check -> lint -> typecheck -> test -> build
pnpm format:check  # Verify Prettier formatting (use `pnpm format` to write changes)
pnpm lint          # Run ESLint across authored JS/TS/TSX files and boundary rules (use `pnpm lint:fix` to apply fixes)
pnpm typecheck     # Build @paperforge/shared, then type-check @paperforge/api and @paperforge/web
pnpm test          # Build @paperforge/shared, then run Vitest across all 3 workspaces (use `pnpm test:watch` for multi-workspace watch)
pnpm build         # Dependency-ordered full build
```

GitHub Actions CI (`.github/workflows/ci.yml`) runs `pnpm install --frozen-lockfile` and `pnpm check` across `ubuntu-latest` and `windows-latest` with `fail-fast: false` (both runners passed at foundation code revision `4598b66`, [run `45856446203`](https://github.com/Nazarick0912/PaperForge/actions/runs/45856446203)).

## Documentation Map

- **Onboarding & Workflow**: [CONTRIBUTING.md](./CONTRIBUTING.md) · [Development Setup](./docs/development/setup.md) · [Phase 02 Handover Guide](./docs/development/phase-02-handover.md) · [Roadmap & Backlog](./docs/roadmap.md) · [OpenAI-compatible models](./docs/development/openai-compatible-models.md)
- **Architecture & ADRs**: [Architecture Overview](./docs/architecture/overview.md) · [Module Boundaries](./docs/architecture/module-boundaries.md) · [ADR-0001](./docs/architecture/decisions/0001-modular-monolith.md) · [ADR-0002](./docs/architecture/decisions/0002-technology-stack.md) · [ADR-0003](./docs/architecture/decisions/0003-shared-contracts.md) · [ADR-0004](./docs/architecture/decisions/0004-local-execution.md) · [ADR-0005](./docs/architecture/decisions/0005-document-ingestion-scope.md) · [ADR-0006](./docs/architecture/decisions/0006-ai-provider-strategy.md) · [ADR-0007](./docs/architecture/decisions/0007-educational-domain-architecture.md) · [ADR-0008](./docs/architecture/decisions/0008-local-persistence.md) · [ADR-0009](./docs/architecture/decisions/0009-hybrid-document-ingestion-contracts.md) · [ADR-0010](./docs/architecture/decisions/0010-openai-compatible-models.md)
- **Domain & Service Contracts**: [`SourceDocument` (`PF-02.2` + `PF-04.2`)](./docs/contracts/source-document.md) · [`PortableContent` (`PF-02.3`)](./docs/contracts/portable-content.md) · [Assessment Foundation (`PF-02.3`)](./docs/contracts/assessment-foundation.md) · [Examination Domain (`PF-02.4`)](./docs/contracts/exam-domain.md) · [Quiz Domain (`PF-02.5`)](./docs/contracts/quiz-domain.md) · [Slide Deck Domain (`PF-02.6`)](./docs/contracts/slide-domain.md) · [Backend Service Interfaces (`PF-02.7` + `PF-04.2`)](./docs/contracts/service-interfaces.md)
- **Requirements**: [System Requirements](./docs/requirements/system-requirements.md) · [Traceability Matrix](./docs/requirements/traceability.md)
- **Module Specifications**: [Module 1 (Exam)](./docs/modules/01-exam-generator.md) · [Module 2 (Quiz)](./docs/modules/02-quiz-generator.md) · [Module 3 (Editor & Export)](./docs/modules/03-assessment-editor.md) · [Module 4 (Slides)](./docs/modules/04-slide-generator.md)
- **AI Coding Agents**: [AGENTS.md](./AGENTS.md)

## Prototype Limitations

- **Local-only execution & security boundary**: All servers bind to `127.0.0.1` (`@paperforge/api` rejects non-loopback `HOST` values). Loopback binding reduces accidental network exposure risk, but does not constitute complete security. Authentication and institutional educator verification are deferred; do not expose this prototype on shared networks.
- **Foundation stage & nonblocking verification boundaries**: Current tests validate HTTP, contract, UI shell, and process-supervision infrastructure — not completed educational authoring features. PF-01.8 technical acceptance verified fresh Windows installation, hosted Windows/Ubuntu CI, Chromium desktop/mobile navigation, Windows junction containment, and native Windows `Ctrl+C` shutdown on isolated ports; default-port (`3000`/`5173`) startup/shutdown confirmation remains an owner check, OS-restricted filesystem-link variants remain deferred where unsupported or unpermitted, individual teammate onboarding completion is not claimed, and Phase 01 acceptance does not claim exhaustive browser, OS, or filesystem compatibility.
- **Future document & AI boundaries**: Approved `DEC-002` ([ADR-0009](./docs/architecture/decisions/0009-hybrid-document-ingestion-contracts.md)) authorizes native-first hybrid ingestion of `PDF`/`DOCX`/`PPTX` files (contracts implemented in `PF-04.2-B`; operational adapters and visual asset storage belong to `PF-04.3`/`PF-04.4`), and AI-generated materials (`PF-02.7` interfaces / Phase 05 implementation) remain editable drafts subject to educator review before finalization.
