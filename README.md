# PaperForge

PaperForge is a local, AI-assisted authoring platform for educators. The four-member CAT304 project uses a TypeScript monorepo with a React web app, a Hono API, and a shared package of Zod contracts.

## What ships

| Area                                                                    | Current workflow                                                                                                                                                         |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Accounts                                                                | Register or sign in with a local account. Sessions protect the workspace. Saved sources, blueprints, assessments, and decks are scoped to their owners.                  |
| Source Library (`/sources`)                                             | Upload PDF, DOCX, and PPTX files. Review extraction evidence, readiness, and overviews. Select source material for generation, which uses an owner-scoped passage index. |
| [Exam Studio](./docs/modules/01-exam-generator.md) (`/exams`)           | Extract and confirm a blueprint, generate an exam and marking scheme, and edit or regenerate individual questions.                                                       |
| [Quiz Studio](./docs/modules/02-quiz-generator.md) (`/quizzes`)         | Generate and edit source-based quizzes with suggested answers and explanations.                                                                                          |
| [Assessment editing and export](./docs/modules/03-assessment-editor.md) | Edit in Exam or Quiz Studio. Preview printable assessments, export exams and quizzes to PDF, and export supported quizzes to Moodle XML.                                 |
| [Slide Studio](./docs/modules/04-slide-generator.md) (`/slides`)        | Generate outlines and decks, edit and preview slides, refine slides or sections, and export PPTX.                                                                        |

The API uses SQLite v16 and private storage under the gitignored `.data/` directory. Mock educational generation and native-only ingestion are the defaults. Gemini is available for the exam generation and blueprint extraction pilots and for visual reading. An OpenAI-compatible model server can generate exams, quizzes, blueprints, and slides. Configure visual reading separately. [Model server setup](./docs/development/openai-compatible-models.md)

Review AI-generated drafts before using them. DOCX export is deferred. See the roadmap for the scope of live Gemini acceptance and the outstanding owner reviews. [Roadmap and backlog](./docs/roadmap.md)

## Run locally

Use Node.js `>=24.22.3 <25` and pnpm `11.29.0`.

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://127.0.0.1:5173`. The development sign-in page offers seeded local accounts. The Vite server proxies API requests to `127.0.0.1:3000`.

For the compiled app, configure an administrator for a fresh database. Run `pnpm build` followed by `pnpm start`, then open `http://127.0.0.1:3000`. Both modes bind to loopback. The setup guide covers accounts, provider settings, and the Chromium requirement for PDF export. [Development setup](./docs/development/setup.md)

Run `pnpm check` for formatting, lint, type checks, tests, and builds. GitHub Actions runs these stages and compiled verifiers in parallel jobs on Ubuntu and Windows. [CI troubleshooting](./CONTRIBUTING.md#7-verification-before-integration--inspecting-ci-failures)

## Documentation map

- [Development setup](./docs/development/setup.md), [Source Library](./docs/development/source-library.md), and [contributing](./CONTRIBUTING.md)
- [Architecture overview](./docs/architecture/overview.md), [module boundaries](./docs/architecture/module-boundaries.md), and [engineering instructions](./AGENTS.md)
- [System requirements](./docs/requirements/system-requirements.md) and [traceability matrix](./docs/requirements/traceability.md)
- [Source documents](./docs/contracts/source-document.md), [portable content](./docs/contracts/portable-content.md), [assessment foundation](./docs/contracts/assessment-foundation.md), [exam domain](./docs/contracts/exam-domain.md), [quiz domain](./docs/contracts/quiz-domain.md), [slide domain](./docs/contracts/slide-domain.md), and [service interfaces](./docs/contracts/service-interfaces.md)
- [Roadmap and backlog](./docs/roadmap.md) and [Phase 02 handover record](./docs/development/phase-02-handover.md)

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
