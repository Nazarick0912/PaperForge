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

PaperForge is a local TypeScript modular monolith for a four-member CAT304 educational authoring project.

- **Accounts and storage.** Local accounts, sessions, and per-user ownership protect workspace records. The API uses SQLite v16 and private `.data/` storage.
- **Source Library.** PDF, DOCX, and PPTX ingestion supplies evidence, readiness, overviews, and passage search. Keep citations tied to the immutable source. Treat generation references as a scope. Use the issued passage packer for instructional evidence, including AI readings. Never impose a line count on the selection.
- **Authoring.** Module 1 owns Exam Studio and coordinates the shared foundation. Module 2 owns Quiz Studio. Module 3 owns assessment editing and PDF and Moodle XML exports. Module 4 owns Slide Studio and PPTX export. The workspace uses `/`, `/sources`, `/exams`, `/quizzes`, and `/slides`.
- **Model providers.** Mock generation and native-only ingestion are the defaults. Gemini exam generation, blueprint extraction, and visual reading have separate gates. Keep the Gemini exam pilot's separate wire and authorization checks. OpenAI-compatible servers support exam, quiz, blueprint, and slide generation, with separately enabled visual reading.
- **Verification.** `pnpm check` runs locally in sequence. GitHub Actions runs format and lint, builds and compiled verifiers, shared and web tests, and sharded API tests in parallel on Ubuntu and Windows.

DOCX export is deferred. Live Gemini PDF acceptance, owner reviews, and deferred observations are tracked in the [roadmap](./docs/roadmap.md).

## 4. Architecture Rules

Preserve the approved baseline in the [architecture overview](./docs/architecture/overview.md), [module boundaries](./docs/architecture/module-boundaries.md), and ADRs 0001 through 0017, including [educational domain architecture](./docs/architecture/decisions/0007-educational-domain-architecture.md), [local persistence](./docs/architecture/decisions/0008-local-persistence.md), and [hybrid document ingestion contracts](./docs/architecture/decisions/0009-hybrid-document-ingestion-contracts.md).

- **Approved TypeScript monorepo**: Keep the three workspaces — `apps/web` (`@paperforge/web`), `apps/api` (`@paperforge/api`), and `packages/shared` (`@paperforge/shared`) — using strict TypeScript (`6.0.3`), ESM (`"type": "module"`), Node.js 24 LTS (`>=24.22.3 <25`, reference `24.22.3`), and `pnpm` `11.29.0`.
- **Workspace & module boundaries**:
  - Frontend module code belongs in `apps/web/src/features/{exam,quiz,slides}/`. Assessment editing lives in the respective studios.
  - Backend module code belongs in `apps/api/src/modules/{exam,quiz,editor,slides}/` (namespaces `/api/v1/exams`, `/api/v1/quizzes`, `/api/v1/assessments`, and `/api/v1/slides`).
  - Shared foundation paths require review before modification. This includes `packages/shared/`, `apps/web/src/{app,components,lib/api,pages,styles,features/dashboard}/`, `apps/api/src/{app.ts,index.ts,config,middleware,routes,services,infrastructure}`, and root config.
- **Single public shared entry point**: Import shared schemas and types exclusively from `"@paperforge/shared"` (compiled `packages/shared/dist/index.js` + `dist/index.d.ts`). Never import from `packages/shared/src/*`, private `dist/*` subpaths, or custom cross-workspace path aliases. Keep `packages/shared` strictly browser-safe and runtime-independent.
- **No cross-workspace or cross-feature private imports**: Do not import another workspace's private source files or another module's internal files.
- **No duplicate contracts or shared services**: Do not duplicate domain/transport schemas in `apps/web` or `apps/api`. Do not build separate document parsers, SQLite databases, AI provider clients, or competing assessment export pipelines inside individual modules.
- **Browser vs. server isolation**: Keep backend-only logic, server filesystem paths, database internals, and secrets strictly out of `apps/web`.
- **Runtime validation**: Validate all untrusted inputs (HTTP bodies, headers, environment variables, file uploads) and all AI outputs (mock or real) at runtime with Zod.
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

- [README](./README.md) and [contributing](./CONTRIBUTING.md)
- [Architecture overview](./docs/architecture/overview.md) and [module boundaries](./docs/architecture/module-boundaries.md)
- [Source documents](./docs/contracts/source-document.md), [portable content](./docs/contracts/portable-content.md), [assessment foundation](./docs/contracts/assessment-foundation.md), [exam domain](./docs/contracts/exam-domain.md), [quiz domain](./docs/contracts/quiz-domain.md), [slide domain](./docs/contracts/slide-domain.md), and [service interfaces](./docs/contracts/service-interfaces.md)
- [System requirements](./docs/requirements/system-requirements.md) and [traceability matrix](./docs/requirements/traceability.md)
- [Module 1 Exam](./docs/modules/01-exam-generator.md), [Module 2 Quiz](./docs/modules/02-quiz-generator.md), [Module 3 Editor](./docs/modules/03-assessment-editor.md), and [Module 4 Slides](./docs/modules/04-slide-generator.md)
- [Development setup](./docs/development/setup.md), [Source Library](./docs/development/source-library.md), and [OpenAI-compatible setup](./docs/development/openai-compatible-models.md)
- [Phase 02 handover record](./docs/development/phase-02-handover.md) and [roadmap and deferred observations](./docs/roadmap.md)

### Architecture decision records

- [ADR-0001. Modular Monolith and TypeScript Monorepo](./docs/architecture/decisions/0001-modular-monolith.md)
- [ADR-0002. Approved Frontend, Backend, and Development Technology Stack](./docs/architecture/decisions/0002-technology-stack.md)
- [ADR-0003. Compiled Shared Contracts, Public Package Exports, and Zod Runtime Validation](./docs/architecture/decisions/0003-shared-contracts.md)
- [ADR-0004. Local-Only Execution, Loopback Binding, Private Local Data, and Deferred Authentication](./docs/architecture/decisions/0004-local-execution.md)
- [ADR-0005. Initial Text-Based Document Ingestion Scope and Common `SourceDocument` Boundary](./docs/architecture/decisions/0005-document-ingestion-scope.md)
- [ADR-0006. Mock-First AI-Provider Strategy and Controlled Provider Evaluation](./docs/architecture/decisions/0006-ai-provider-strategy.md)
- [ADR-0007. Educational Domain Architecture, Provisional Module Defaults, and Incremental Contract Releases](./docs/architecture/decisions/0007-educational-domain-architecture.md)
- [ADR-0008. Local SQLite and Private File Storage](./docs/architecture/decisions/0008-local-persistence.md)
- [ADR-0009. Approved Hybrid Document Ingestion Scope (`DEC-002`) and Shared Ingestion Contracts (`PF-04.2`)](./docs/architecture/decisions/0009-hybrid-document-ingestion-contracts.md)
- [ADR-0010. OpenAI-compatible model servers](./docs/architecture/decisions/0010-openai-compatible-models.md)
- [ADR-0011. Local accounts and ownership](./docs/architecture/decisions/0011-local-accounts-and-ownership.md)
- [ADR-0012. Derived source understanding](./docs/architecture/decisions/0012-source-understanding.md)
- [ADR-0013. Assessment handout presentation](./docs/architecture/decisions/0013-assessment-handout-presentation.md)
- [ADR-0014. Code blocks in assessments](./docs/architecture/decisions/0014-assessment-code-blocks.md)
- [ADR-0015. One teaching visual beside the slide text](./docs/architecture/decisions/0015-slide-visuals.md)
- [ADR-0016. Move and resize existing slide boxes](./docs/architecture/decisions/0016-slide-boxes.md)
- [ADR-0017. Charts, more diagram structures and callout slides](./docs/architecture/decisions/0017-expanded-slide-visuals.md)
