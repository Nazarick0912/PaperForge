# Module Boundaries and Workspace Ownership

PaperForge is developed by four university team members working concurrently. Clear directory ownership and strict import boundaries allow all four modules to progress in parallel without creating merge conflicts or incompatible implementations.

## 1. Feature Module Ownership

| Module       | Name                                      | Owner                                                          | Frontend Directory (Implemented Placeholder) | Backend Directory (Reserved Placeholder) | Provisional Reserved API Namespace | Central Specification                                         |
| ------------ | ----------------------------------------- | -------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------- | ---------------------------------- | ------------------------------------------------------------- |
| **Module 1** | Exam Question Paper Generator             | Module 1 Developer (also leads shared foundation coordination) | `apps/web/src/features/exam/`                | `apps/api/src/modules/exam/`             | `/api/v1/exams`                    | [01-exam-generator.md](../modules/01-exam-generator.md)       |
| **Module 2** | Interactive Source-Based Quiz Generator   | Module 2 Developer                                             | `apps/web/src/features/quiz/`                | `apps/api/src/modules/quiz/`             | `/api/v1/quizzes`                  | [02-quiz-generator.md](../modules/02-quiz-generator.md)       |
| **Module 3** | Unified Assessment Editor & Export Engine | Module 3 Developer                                             | `apps/web/src/features/editor/`              | `apps/api/src/modules/editor/`           | `/api/v1/assessments`              | [03-assessment-editor.md](../modules/03-assessment-editor.md) |
| **Module 4** | Modular Slide Deck Generator              | Module 4 Developer                                             | `apps/web/src/features/slides/`              | `apps/api/src/modules/slides/`           | `/api/v1/slides`                   | [04-slide-generator.md](../modules/04-slide-generator.md)     |

> **Current status**: Only placeholder React pages (`ExamPage.tsx`, `QuizPage.tsx`, `EditorPage.tsx`, `SlidesPage.tsx`) and backend module `README.md` boundary files exist today. The listed API namespaces are **provisional** placeholders until Phase 02 API contracts are approved; unimplemented `/api/v1/*` routes currently return the standard structured `404` JSON error envelope.

## 2. Shared Foundation Ownership

Shared foundation files are **centrally coordinated** by the Module 1 developer (foundation coordinator) with review from affected module developers before modification.

### Existing Shared Directories and Files (Implemented)

- **Repository root configuration**:
  - `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`
  - `tsconfig.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.github/workflows/ci.yml`, `.node-version`, `.prettierrc.json`, `.prettierignore`, `.editorconfig`, `.gitattributes`, `.gitignore`
  - `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, `docs/`
- **Shared contracts package**:
  - `packages/shared/` (`@paperforge/shared`) — compiled schemas and types exported from `packages/shared/src/index.ts` -> `packages/shared/dist/index.{js,d.ts}`
- **Shared frontend infrastructure (`apps/web`)**:
  - `apps/web/src/app/` — application root, declarative router (`router.tsx`), navigation registry (`navigation.ts`)
  - `apps/web/src/components/` — shared layout (`layout/`), UI primitives (`ui/`), and feedback components (`feedback/`)
  - `apps/web/src/lib/api/` — browser `fetch` API client (`client.ts`, `errors.ts`, `health.ts`)
  - `apps/web/src/pages/` — generic fallback pages (`NotFoundPage.tsx`)
  - `apps/web/src/styles/` — shared Tailwind CSS v4 tokens and global styling (`index.css`)
  - `apps/web/src/features/dashboard/` — shared landing dashboard and live backend health status
  - `apps/web/vite.config.ts`, `apps/web/vitest.config.ts`, `apps/web/tsconfig*.json`, `apps/web/package.json`
- **Shared backend infrastructure (`apps/api`)**:
  - `apps/api/src/app.ts` — Hono application factory and top-level route mounting
  - `apps/api/src/index.ts` — server lifecycle, startup modes, and graceful shutdown
  - `apps/api/src/config/` — Zod environment loading and validation (`env.ts`)
  - `apps/api/src/middleware/` — structured error handling (`errors.ts`) and compiled SPA static serving (`frontend.ts`)
  - `apps/api/src/routes/` — infrastructure routes (`health.ts`, `dev.ts`)
  - `apps/api/src/services/` — backend-local service interfaces, `ServiceError`, pure `resolveSourceContext`, and isolated `createServiceFixtures()` factory (technically accepted in `PF-02.7-R1-V` with `OBS-P02-019`–`021` closed; module-owner review pending; operational parsers and AI adapters remain in Phases 04–05)
  - `apps/api/src/infrastructure/` — shared SQLite repositories, migrations, and private file storage
  - `apps/api/scripts/` — supervised backend dev runner (`dev.mjs`)
  - `apps/api/.env.example`, `apps/api/tsconfig*.json`, `apps/api/vitest.config.ts`, `apps/api/package.json`

### Shared Infrastructure and Planned Adapters

Backend infrastructure code lives under `apps/api/src/{services,infrastructure}/`. API startup creates the private runtime directory under gitignored repository-root `.data/`. The shared services directory holds the `PF-02.7` interfaces, `ServiceError`, `resolveSourceContext`, and deterministic fixtures. Concrete ingestion and AI adapters are planned for Phases 04 and 05.

| Path                                                                                                                                      | Target Phase                                                                                          | Intended Shared Responsibility                                                                                                                                                | Consumers                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `apps/api/src/infrastructure/database/`                                                                                                   | Phase 03 (`DEC-001`, `OBS-001`)                                                                       | Shared `node:sqlite` connection, migrations, and document repositories                                                                                                        | All modules                                                      |
| `apps/api/src/infrastructure/storage/`                                                                                                    | Phase 03 (`DEC-001`)                                                                                  | Private file storage under repository-root `.data/`                                                                                                                           | Document ingestion, export artifacts                             |
| `.data/`                                                                                                                                  | Phase 03+ (gitignored runtime directory)                                                              | SQLite database and sidecars, source originals, and disk-backed export artifacts                                                                                              | Backend runtime only                                             |
| `apps/api/src/services/documents/` _(interface accepted in `PF-02.7-R1-V`; `PF-04.2` contracts implemented; operational parsers planned)_ | `PF-02.7` interface; `PF-04.2` shared contracts; `PF-04.3`/`PF-04.4` operational adapters (`DEC-002`) | Common native-first hybrid PDF/DOCX/PPTX ingestion producing `SourceDocument` with optional structured `ingestion` metadata (separate from Module 1 blueprint interpretation) | Modules 1, 2, 4                                                  |
| `apps/api/src/services/ai/` _(interfaces accepted in `PF-02.7-R1-V`; adapters planned)_                                                   | `PF-02.7` interfaces; Phase 05 `AI_PROVIDER=mock` & Gemini adapters (`DEC-003`)                       | Centralized backend AI generation/regeneration interfaces (operational mock provider first, then evaluated Gemini provider)                                                   | Modules 1, 2, 4 (and optional future editor helpers if approved) |

> Do not create placeholder runtime directories, database tables, service files, or speculative implementations for these paths until their respective Phase 02–05 tasks are approved.

### Model & Layer Separation Within Existing Workspaces

Without adding new packages or generic infrastructure frameworks, keep six boundaries distinct (see [ADR-0007](./decisions/0007-educational-domain-architecture.md) for canonical definitions):

- **Domain models** (`@paperforge/shared`): runtime-independent canonical educational Zod schemas (`SourceDocument`, blueprints, assessments, slides).
- **API transport contracts** (`@paperforge/shared` + `apps/api/src/modules/*`): HTTP request/response envelopes and standardized `ApiErrorResponse`.
- **Service interfaces** (`apps/api/src/services/*`): backend orchestration contracts (`PF-02.7`) decoupling modules from concrete parsers/SDKs.
- **Persistence models** (`apps/api/src/infrastructure/{database,storage}/`): SQLite tables/repositories and private `.data/` storage mappings (Phase 03).
- **Provider-specific output**: raw parser or LLM outputs contained inside backend adapters and validated against `@paperforge/shared` before crossing out.
- **Frontend state** (`apps/web/src/features/*`): ephemeral UI and editor-library state kept separate from canonical domain models.

## 3. Dependency and Import Rules

```mermaid
flowchart LR
  Shared["@paperforge/shared\n(compiled public entry point)"]
  WebShared["apps/web shared\n(app, components, lib/api)"]
  WebFeat["apps/web/src/features/<module>"]
  ApiShared["apps/api shared\n(config, middleware, services, infrastructure)"]
  ApiMod["apps/api/src/modules/<module>"]

  WebShared --> Shared
  WebFeat --> WebShared
  WebFeat --> Shared
  ApiShared --> Shared
  ApiMod --> ApiShared
  ApiMod --> Shared
```

### Mandatory Boundary Constraints

1. **Single public entry point for `@paperforge/shared`**:
   - Both `apps/web` and `apps/api` must import shared schemas and types exclusively from `"@paperforge/shared"`.
   - Never import from `packages/shared/src/*`, private `packages/shared/dist/*` subpaths, or custom TypeScript path aliases.
2. **Browser-safe shared package**:
   - `packages/shared` must remain runtime-independent. It must never import React, Hono, Node.js standard libraries (`node:fs`, `node:path`, etc.), browser globals, environment variables, database code, or AI SDKs.
3. **No cross-feature private imports**:
   - `apps/web/src/features/exam/` must not import internals from `features/quiz/`, `features/editor/`, or `features/slides/` (and vice versa).
   - `apps/api/src/modules/exam/` must not import internal helpers or private route handlers from `modules/quiz/`, `modules/editor/`, or `modules/slides/`.
   - Cross-module handoffs (such as Module 1 and Module 2 sending structured drafts to Module 3) must use approved contracts in `@paperforge/shared`, documented backend service interfaces, or persisted assessment records via shared infrastructure.
4. **No frontend access to backend internals or filesystem**:
   - `apps/web` must never import from `apps/api` or reference backend hostnames, ports, filesystem paths, `.data/`, or database internals.
   - All browser HTTP calls must go through `apps/web/src/lib/api/` using normalized relative `/api/...` paths.
5. **No duplicated shared capabilities (module-local deterministic substitutes allowed for early UI work)**:
   - Individual modules must not add separate document parsers, separate AI provider clients, separate SQLite connections, separate error envelope formats, or competing assessment export pipelines.
   - Before Phases 03–05 shared services are complete, modules may use **module-local deterministic substitutes** (in-memory fixtures/stubs inside their own module directory) conforming to released `@paperforge/shared` contracts to build UI workflows in parallel (see [ADR-0007](./decisions/0007-educational-domain-architecture.md) and [Roadmap](../roadmap.md)).
6. **Private file containment**:
   - Uploaded documents, SQLite databases, and generated private files must remain outside `apps/web/dist` and any statically served directory.

### Automated Boundary Enforcement & Known Limitations

`eslint.config.mjs` enforces static import boundaries via `pnpm lint` (and `pnpm check`) as a **lightweight development quality gate**, **not** an application security boundary:

- **Enforced automatically**:
  - **Static package-specifier imports** (`no-restricted-imports`): Blocks private `@paperforge/shared/*`, `@paperforge/api`, and `@paperforge/web` package/subpath imports repository-wide; blocks `node:*`, bare Node.js built-ins, and Hono packages in `apps/web/src/**/*.{ts,tsx}`; blocks React/Router/Lucide packages in `apps/api/src/**/*.ts`; and blocks Node.js built-ins, React, Hono, Vite, and Vitest in `packages/shared/src/**/*.ts`.
  - **Static type-only imports and re-exports**: Both `no-restricted-imports` and `paperforge/enforce-boundaries` check `import type`, `export ... from`, and `export * from`.
  - **Relative literal dynamic imports**: The custom `paperforge/enforce-boundaries` rule resolves relative specifiers (`./`, `../`) on static `import`, `export ... from`, `export * from`, and literal `import("./...")` / `import("../...")` expressions against the repository root to block traversal into `packages/shared/`, cross-workspace `apps/web` <-> `apps/api` imports, escapes out of `packages/shared/src/`, and cross-feature imports among `exam`, `quiz`, `editor`, and `slides` (while permitting shared composition such as `apps/web/src/app/router.tsx`).
- **Known limitations (not caught automatically)**:
  - **Literal dynamic package imports**: Dynamic package imports such as `import("node:fs")`, `import("hono")`, or `import("@paperforge/shared/dist/index.js")` bypass ESLint's built-in `no-restricted-imports` package checks (which inspect static declarations/re-exports) and are not intercepted by the relative-path custom rule.
  - **Browser JavaScript files**: Non-TypeScript files under `apps/web/src/**/*.{js,mjs,cjs}` are covered by base JS and relative-boundary rules, but do not receive the TypeScript-scoped (`apps/web/src/**/*.{ts,tsx}`) browser-runtime package filter.
  - **Computed dynamic imports, `require` calls, and unconfigured aliases**: Computed dynamic imports (`import(expr)`), `require(...)` calls, and hypothetical unconfigured path aliases cannot be statically resolved.

Code review and TypeScript compilation (`pnpm typecheck`) remain essential alongside `pnpm lint`.

## 4. Coordinating Shared Changes

Routine work inside a module's own feature/module directory (`apps/web/src/features/<module>/` and `apps/api/src/modules/<module>/`) can proceed independently on a module branch.

Changes to any **shared foundation** path require coordination before merging:

1. **Identify affected parties**:
   - Any change to `packages/shared` schemas or shared handoff models affects both producing and consuming modules (e.g., exam/quiz draft contracts affect Modules 1, 2, and 3; `SourceDocument` affects Modules 1, 2, and 4).
   - Any change to `apps/api/src/app.ts`, `apps/web/src/app/router.tsx`, shared UI primitives, shared API client, or root dependencies affects the entire team.
2. **Propose before implementing**:
   - Share the intended contract or interface change with the foundation coordinator (Module 1 developer) and every affected module owner before altering shared files.
3. **Verify across all workspaces**:
   - Run `pnpm check` after any shared change so no module is broken silently.

See [CONTRIBUTING.md](../../CONTRIBUTING.md) for the full team branching and integration workflow.
