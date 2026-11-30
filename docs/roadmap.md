# PaperForge Project Roadmap & Engineering Backlog

This roadmap tracks completed Phase 01 foundation milestones and acceptance evidence, the Phase 02 incremental educational contract release plan (`PF-02.1`–`PF-02.8`), subsequent Phase 03–05+ infrastructure and module delivery stages, project schedule targets, and engineering observations.

## 1. Phase 01 — Foundation Progress (Completed)

> Phase 01 is complete and merged on `main` (`67c5c8e3e9b8a412dbf2faa12b59c773d01abf52`; accepted foundation code revision `4598b6622e00326079f32d976e3916773f4f601d`). Phase 02 is underway starting with `PF-02.1` architectural alignment.

| Task            | Scope                                                                                                                                                             | Status                      | Reference                                                                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **PF-01.1**     | Architecture baseline approval and project foundation plan                                                                                                        | **Approved**                | Foundation baseline                                                                                                                            |
| **PF-01.2**     | Monorepo initialization (`pnpm` workspaces, strict TypeScript, Prettier, base configs)                                                                            | **Approved and committed**  | Commit `32b5ca3`                                                                                                                               |
| **PF-01.3**     | Shared frontend application shell, responsive navigation, dashboard, and 4 module placeholder routes                                                              | **Approved and committed**  | Commit `6a78ee6`                                                                                                                               |
| **PF-01.4**     | Hono backend HTTP foundation, Zod env validation, structured errors, health & dev-echo routes                                                                     | **Approved and committed**  | Commit `f3ba0e6`                                                                                                                               |
| **PF-01.5**     | Compiled `@paperforge/shared` contracts, frontend API client, live dashboard health, dev supervision, and integrated compiled serving (301 tests across 10 files) | **Approved and committed**  | Commit `20a5b4f` (independently approved with non-blocking observations)                                                                       |
| **PF-01.6**     | Repository documentation, ADRs, requirements, traceability, module specifications, and team onboarding                                                            | **Approved and committed**  | Commit `3cebeaa` (23 Markdown files)                                                                                                           |
| **PF-01.7**     | ESLint (`eslint.config.mjs`), import boundaries, unified `pnpm check` gate, `.github/workflows/ci.yml`, and `OBS-007`/`008`/`022`–`026` follow-ups (338 tests)    | **Approved and committed**  | Commit `613bf77` (independently accepted after PF-01.7-R1/R2)                                                                                  |
| **PF-01.7-CI1** | Native Linux (`ubuntu-latest`) POSIX termination-signal portability in `dev-supervisor.test.ts` synthetic fixtures                                                | **Completed and committed** | Commit `4598b66`; hosted Windows & Ubuntu CI passed ([run `45856446203`](https://github.com/Nazarick0912/PaperForge/actions/runs/45856446203)) |
| **PF-01.8**     | Independent team-readiness verification (fresh Windows clone, frozen install, Chromium desktop/mobile, native Windows `Ctrl+C`, junction containment, hosted CI)  | **Approved and merged**     | Audited at `4598b66`; acceptance documentation closed at `babd8db` and merged on `main` (`67c5c8e`)                                            |

## 2. Phase 02 — Incremental Educational Contract Releases (`PF-02.1`–`PF-02.8`)

> Phase 02 delivers runtime-independent educational Zod contracts, validated fixtures, and core backend service interfaces in incremental releases so modules can begin parallel work without waiting for all of Phase 02 or Phases 03–05 to complete. See [ADR-0007](./architecture/decisions/0007-educational-domain-architecture.md) for the eight foundation lead-approved architectural principles and provisional module defaults (individual module-owner review pending).

| Milestone   | Scope                                                                                                                                                                                                                                                                                          | Parallelism & Dependencies                                              | Status                                                                                                                   |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **PF-02.1** | Domain Architecture & Requirements Alignment (`ADR-0007`, provisional defaults, ambiguity resolution, release & readiness plan)                                                                                                                                                                | Foundation prerequisite for `PF-02.2`–`PF-02.8`                         | **Accepted and committed** (`f983194`; module-owner review pending)                                                      |
| **PF-02.2** | Shared `SourceDocument` Contract ([spec](./contracts/source-document.md): segments, locators, warnings, references, fixtures)                                                                                                                                                                  | Unblocks `PF-02.3` and `PF-02.6` independently                          | **Technically accepted (`PF-02.2-C` / `R1`)** _(module-owner review pending)_                                            |
| **PF-02.3** | Unified Assessment & Question Contracts ([`PortableContent`](./contracts/portable-content.md), [`AssessmentBase`/`QuestionBase`](./contracts/assessment-foundation.md))                                                                                                                        | Can proceed in parallel with `PF-02.6` after `PF-02.2`                  | **Technically accepted (`PF-02.3-D` / `R1`)** _(module-owner review pending)_                                            |
| **PF-02.4** | Examination Domain Contracts ([spec](./contracts/exam-domain.md): candidate, blueprint, exam assessment, 3-level hierarchy, optional policies, marking guidance, mark/conformity/replacement utilities)                                                                                        | Can proceed in parallel with `PF-02.5` once `PF-02.3` is stable         | **Technically accepted (`PF-02.4-D` / `PF-02.4-R1-V`)** _(Module 3 owner review pending)_                                |
| **PF-02.5** | Quiz Domain Contracts ([spec](./contracts/quiz-domain.md): generation config, typed MCQ/T-F/fill-in-blank/short-answer schemas, literal text-matching policy, `QuizAssessment`, mark/conformity/replacement utilities)                                                                         | Can proceed in parallel with `PF-02.4` once `PF-02.3` is stable         | **Technically accepted (`PF-02.5-D`; `OBS-P02-011`–`014` doc fixes in `PF-02.5-F`)** _(Module 2/3 owner review pending)_ |
| **PF-02.6** | Slide Deck Domain Contracts ([spec](./contracts/slide-domain.md): generation config, outline, canonical deck, 4 layouts, math-free content, 16:9/themes/notes, conformity & slide/section replacement utilities)                                                                               | Independent of `PF-02.3`–`PF-02.5`; can run in parallel after `PF-02.2` | **Technically accepted (`PF-02.6-D`; `OBS-P02-015`–`018` doc fixes in `PF-02.6-F`)** _(Module 4 owner review pending)_   |
| **PF-02.7** | Core Service Interfaces & Deterministic Fixtures ([spec](./contracts/service-interfaces.md): backend-local ingestion & AI service interfaces, `ServiceError`, pure `resolveSourceContext`, and isolated `createServiceFixtures()` factory; operational `AI_PROVIDER=mock` belongs to Phase 05) | Aligns backend orchestration contracts for Phases 04–05 and modules     | **Technically accepted (`PF-02.7-R1-V`; `OBS-P02-019`–`021` closed)** _(module-owner review pending)_                    |
| **PF-02.8** | Contract Integration & Module Readiness (canonical `AssessmentSchema` union, cross-contract validation, export review, and Phase 02 module-owner sign-off; feature HTTP DTOs/routes and export adapters belong to implementation phases)                                                       | Closes Phase 02 contract suite                                          | **Planned**                                                                                                              |

### Release Sequence & Feature-Specific Module Readiness Gates

- **Representative fixtures per release**: Each contract milestone (`PF-02.2`–`PF-02.6`) ships with representative Zod-validated fixtures.
- **Module-local deterministic substitutes**: Modules may develop UI workflows and local validation logic using deterministic in-memory substitutes inside their own module directory before Phases 03–05 shared services are complete.
- **Cross-module coordination**: Finalized cross-module contracts must be coordinated with affected module owners before locking exports in `@paperforge/shared`.
- **No full-phase blocking**: Modules do **not** have to wait for `PF-02.8` to begin gated work:

| Module                | Early UI & Local Workflow Readiness Gate                                                   | Full Shared-Service & Cross-Module Integration Gate                                                       |
| --------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| **Module 1 (Exam)**   | `PF-02.2` (`SourceDocument`) + `PF-02.4` (Exam blueprint & exam variant, on `PF-02.3`)     | `PF-02.7` service interfaces, Phase 03 persistence, Phase 04 ingestion, Phase 05 AI, Module 3 handoff     |
| **Module 2 (Quiz)**   | `PF-02.2` (`SourceDocument`) + `PF-02.5` (Quiz variant, on `PF-02.3`)                      | `PF-02.7` service interfaces, Phase 03 persistence, Phase 04 ingestion, Phase 05 AI, Module 3 handoff     |
| **Module 3 (Editor)** | `PF-02.3` (core unified editor); `PF-02.4` (exam/marking views & PDF); `PF-02.5` (Moodle)  | Confirmed `DEC-006` editor/math/export dependencies, Phase 03 persistence & `.data/`, Module 1/2 handoffs |
| **Module 4 (Slides)** | `PF-02.2` (`SourceDocument`) + `PF-02.6` (Slide outline & deck — independent of `PF-02.3`) | `PF-02.7` service interfaces, confirmed `DEC-007` (`PptxGenJS`), Phases 03–05 persistence/ingestion/AI    |

## 3. Subsequent Implementation Phases (Phase 03 and Beyond)

1. **Phase 03 — Local Persistence & Private `.data/` Storage**:
   - Resolve `DEC-001` (SQLite driver/ORM) and `OBS-001` (SQLite sidecar exclusions); implement `apps/api/src/infrastructure/database/` and `apps/api/src/infrastructure/storage/` writing runtime data strictly inside gitignored repository-root `.data/`.
2. **Phase 04 — Shared Document Ingestion**:
   - Benchmark extraction candidates (`unpdf`, `Mammoth`, `MarkItDown` — with explicit Python architectural review if `MarkItDown` is considered) on equivalent non-confidential fixtures (`DEC-002`) and implement shared text-based `PDF`/`DOCX`/`PPTX` ingestion (`apps/api/src/services/documents/`).
3. **Phase 05 — Shared AI-Provider Abstraction**:
   - Implement `apps/api/src/services/ai/` (`DEC-003`) with a deterministic **mock AI provider first**, followed by controlled evaluation of eligible **Gemini API free-tier** models on **non-confidential synthetic fixtures**.
4. **Subsequent Stages — Module Feature, Export, Integration & CAT304 Submission**:
   - Complete Modules 1–4 authoring workflows, export pipelines (PDF, Moodle XML, optional deferred DOCX, PPTX), end-to-end cross-module handoffs (Module 1 -> Module 3 PDF; Module 2 -> Module 3 Moodle XML; Module 4 preview -> PPTX), acceptance testing, and final CAT304 submission.

## 4. Schedule Targets

> The dates below represent **project planning targets**, not guaranteed delivery commitments.

- **Planning Start**: November 2026.
- **Integrated Prototype Target**: Approximately one month from the November 2026 planning start (target: December 2026) to reach an integrated working prototype across all four modules.
- **Official University Project Deadline**: Late January 2027 (allowing time after the initial integrated prototype for export hardening, controlled Gemini evaluation, system testing, and CAT304 final submission).

## 5. Engineering Observations Status & Phase 01 Acceptance Record

### Accepted and Closed (PF-01.7 / PF-01.7-CI1 / PF-01.8)

| Observation ID | Topic                                                 | Status                  | Resolution Summary                                                                                                                                                                                                                                                                                 |
| -------------- | ----------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`OBS-007`**  | TypeScript editor project discovery                   | **Accepted and closed** | Added solution-style root `tsconfig.json` and updated `apps/web/tsconfig.json` to reference `tsconfig.app.json` and `tsconfig.node.json` without enabling composite emit.                                                                                                                          |
| **`OBS-008`**  | Navigation test exclusivity                           | **Accepted and closed** | Strengthened `apps/web/src/tests/navigation.test.tsx` to assert single-active-item exclusivity across desktop and mobile navigation regions and module-to-module transitions.                                                                                                                      |
| **`OBS-022`**  | Cancellation during synchronous request preparation   | **Accepted and closed** | Added post-preparation `signal?.aborted` check in `apps/web/src/lib/api/client.ts` plus regression tests preventing fetch and timer/listener leaks if `toJSON()` aborts.                                                                                                                           |
| **`OBS-023`**  | RFC 850 rolling year interpretation                   | **Accepted and closed** | Implemented RFC 9110 §5.6.7 rolling 50-year interpretation in `apps/api/src/middleware/errors.ts` (`isValidHttpDate`) with deterministic boundary tests in `app.test.ts`.                                                                                                                          |
| **`OBS-024`**  | Parameter-constrained `Accept` negotiation            | **Accepted and closed** | Updated `acceptsHtmlNavigation` in `apps/api/src/middleware/frontend.ts` to match media-range parameters regardless of `q` ordering (RFC 9110 §12.5.1) against served `text/html; charset=utf-8` with targeted tests.                                                                              |
| **`OBS-025`**  | Cross-platform failed-signal regression test          | **Accepted and closed** | Updated `apps/api/tests/dev-supervisor.test.ts` across PF-01.7 (`613bf77`) and PF-01.7-CI1 (`4598b66`) for POSIX + Windows signal handling; verified on hosted `windows-latest` and `ubuntu-latest` CI ([run `45856446203`](https://github.com/Nazarick0912/PaperForge/actions/runs/45856446203)). |
| **`OBS-026`**  | Safe retirement of exited process IDs in test cleanup | **Accepted and closed** | Implemented `OwnedProcessRegistry` with owned-handle preference, explicit unresolved-cleanup reporting, failed-assertion fixture teardown, and zero blind numeric-PID signaling in `apps/api/tests/dev-supervisor.test.ts` (accepted in PF-01.7-R2 & CI).                                          |

### Scheduled for Phase 03

| Observation ID | Topic                     | Scope Note                                                                                                                                                                                        |
| -------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`OBS-001`**  | SQLite sidecar exclusions | Confirm `.gitignore` and storage tooling cover all SQLite journal/WAL/SHM sidecar patterns (including `-journal` or driver-specific filenames) when SQLite persistence is introduced in Phase 03. |

### Phase 01 Accepted Verification Evidence (Revision `4598b66`) & Nonblocking Limitations

**Verified in PF-01.8 independent team-readiness audit & hosted CI (`run 45856446203`)**:

- Fresh Windows clone from GitHub with Node.js `24.22.3` and `pnpm` `11.29.0`, `pnpm install --frozen-lockfile` (ordinary local pnpm store), and full fresh-clone `pnpm check` (338 passing tests across 10 files: 60 shared, 215 API, 63 web).
- Hosted GitHub Actions `.github/workflows/ci.yml` passing frozen-lockfile install and `pnpm check` on both `windows-latest` and `ubuntu-latest` ([run `45856446203`](https://github.com/Nazarick0912/PaperForge/actions/runs/45856446203)).
- Unified `pnpm dev` startup, schema-valid direct and proxied `GET /api/v1/health` responses, `POST /api/v1/dev/echo`, compiled integrated `pnpm start` (`NODE_ENV=production`, dev echo disabled), and inherited Vite preview `/api` proxy behavior.
- Real Chromium desktop (`1440×900`) and mobile (`390×844`) navigation, keyboard/`Escape` handling, mobile focus behavior, and backend offline/manual-retry recovery.
- Genuine native Windows `Ctrl+C` shutdown for both `pnpm dev` and `pnpm start` with confirmed termination of audit-owned processes and release of audit-owned listeners, plus real Windows junction containment verification.

**Remaining nonblocking limitations**:

- **Default-port owner check**: PF-01.8 runtime acceptance used isolated ports because default ports `3000` and `5173` were occupied by unrelated processes; confirming startup and shutdown on default ports `3000`/`5173` remains an owner check.
- **OS-restricted filesystem links**: Remaining native filesystem-link variants are deferred where the operating system does not support or permit their creation.
- **Phase 03 SQLite sidecars**: `OBS-001` remains scheduled for Phase 03 SQLite persistence.
- **Scope honesty**: Acceptance does not claim that every teammate has individually completed onboarding or that exhaustive browser, operating-system, or filesystem compatibility has been verified.
