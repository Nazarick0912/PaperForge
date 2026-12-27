# PaperForge architecture overview

## 1. Workspaces

PaperForge is a TypeScript modular monolith. One Hono API hosts the four authoring modules. Startup, authentication, persistence, document extraction, and provider configuration are shared. This keeps local deployment to one process in compiled mode and gives each module a clear ownership boundary. [Module boundaries](./module-boundaries.md)

| Workspace         | Responsibility                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`        | React Router, the authenticated shell, Source Library, and the Exam, Quiz, and Slide studios. Browser calls use the shared API client with relative `/api/...` URLs. |
| `apps/api`        | Hono routes under `/api/v1`, module services, document and model adapters, and storage.                                                                              |
| `packages/shared` | Browser-safe Zod schemas and TypeScript types. Consumers import compiled contracts from `@paperforge/shared`.                                                        |

## 2. Accounts, storage, and source evidence

The public app includes sign-in and registration. Session middleware protects the educator API, and repositories scope records to the active user. Administrator accounts have a separate management area. SQLite v16 stores canonical records, session state, and derived source information. Originals, retained visual assets, and private export files live under the gitignored `.data/` directory. [Local storage](./decisions/0008-local-persistence.md) · [Accounts and ownership](./decisions/0011-local-accounts-and-ownership.md)

Source Library accepts PDF, DOCX, and PPTX. Native extraction supplies text and provenance. Optional visual reading can recover evidence from eligible page regions or embedded images. Upload jobs persist the validated `SourceDocument` and report extraction losses. [Source Library](../development/source-library.md) · [Ingestion design](./decisions/0009-hybrid-document-ingestion-contracts.md)

Derived source records describe readiness and organize evidence into sections and passages. SQLite FTS5 supports owner-scoped passage search for generation. The API builds a structural overview locally. With upload consent, it can request an AI overview when both generation and visual reading use an OpenAI-compatible server. Citations resolve against the immutable source snapshot. Generation uses the issued passage packer within the requested source scope. [Source summaries](../contracts/source-document.md#13-source-library-responses) · [Derived source understanding](./decisions/0012-source-understanding.md)

## 3. Authoring and exports

```mermaid
flowchart LR
  Upload["PDF, DOCX, or PPTX"] --> Library["Source Library"]
  Library --> Evidence["Selected sources and passages"]
  Evidence --> Exam["Exam Studio"]
  Evidence --> Quiz["Quiz Studio"]
  Evidence --> Slides["Slide Studio"]
  Exam --> Editor["Shared assessment editing and export"]
  Quiz --> Editor
  Editor --> Pdf["Exam and quiz PDF"]
  Editor --> Moodle["Quiz Moodle XML"]
  Slides --> Pptx["Slide deck PPTX"]
```

- **Exam Studio** (`/exams`, `/api/v1/exams`) extracts blueprint candidates, lets educators confirm a reviewed structure, and generates exam drafts and marking schemes. Blueprint references supply structure. Instructional references supply content.
- **Quiz Studio** (`/quizzes`, `/api/v1/quizzes`) generates and edits source-grounded quizzes with answers and explanations.
- **Assessment editing and export** (`/api/v1/assessments`) uses the shared `Assessment` union for exams and quizzes. The studios edit saved assessments in place. A4 preview and PDF rendering share the print model, including math, code blocks, and exam handout layouts. Moodle XML export runs a compatibility check for supported quiz questions. DOCX export is deferred. [Assessment editor](../modules/03-assessment-editor.md)
- **Slide Studio** (`/slides`, `/api/v1/slides`) generates outlines and saves decks. The validated deck drives preview and PPTX export. Slides can include source images, diagrams, charts, and callouts. Educators can adjust existing boxes or selectively refine slides. [Slide Studio specification](../modules/04-slide-generator.md)

Canonical schemas retain stable IDs across edits. Provider responses are validated before they update drafts. Keep domain schemas, HTTP contracts, service interfaces, persistence models, provider output, and frontend state at their respective boundaries. [Educational domain architecture](./decisions/0007-educational-domain-architecture.md)

## 4. Model providers

Mock generation and native-only ingestion run by default. OpenAI-compatible servers support exam, quiz, blueprint, and slide generation. Compatible visual reading has its own configuration. Selected content leaves the app when you enable a provider and use it for a request. [OpenAI-compatible setup](../development/openai-compatible-models.md)

Gemini supports separately gated exam generation and blueprint extraction pilots, plus visual extraction. The API keeps Gemini slide generation and refinement disabled at startup even when the slide flags are set. Live slide generation and refinement use an OpenAI-compatible server. Quiz generation uses the mock or an OpenAI-compatible server. [Educational generation guide](../development/educational-generation.md) · [Gemini exam pilot](../development/educational-gemini-pilot.md) · [Gemini blueprint pilot](../development/blueprint-gemini-pilot.md)

## 5. Run modes and verification

- `pnpm dev` builds shared contracts and starts the shared watcher, supervised API, and Vite. Vite serves the app at `127.0.0.1:5173` and proxies `/api` to `127.0.0.1:3000`.
- `pnpm build` followed by `pnpm start` runs the compiled app and API on `127.0.0.1:3000`. Integrated startup sets `NODE_ENV=production` and disables the dev echo route. The API serves the compiled frontend from `apps/web/dist`.
- `pnpm start:api` runs the compiled API by itself. `pnpm preview:web` serves the frontend build on `127.0.0.1:4173` and proxies API requests to a separately running backend.

`pnpm check` runs sequentially. GitHub Actions runs format and lint, builds and compiled verifiers, shared and web tests, and sharded API tests in parallel on Ubuntu and Windows. [Development setup](../development/setup.md) · [CI troubleshooting](../../CONTRIBUTING.md#7-verification-before-integration--inspecting-ci-failures)

## 6. Related documentation

- [Module boundaries and ownership](./module-boundaries.md), [system requirements](../requirements/system-requirements.md), and [requirements traceability](../requirements/traceability.md)
- [Roadmap and backlog](../roadmap.md) and [Phase 02 handover record](../development/phase-02-handover.md)

### Architecture decision records

- [ADR-0001. Modular Monolith and TypeScript Monorepo](./decisions/0001-modular-monolith.md)
- [ADR-0002. Approved Frontend, Backend, and Development Technology Stack](./decisions/0002-technology-stack.md)
- [ADR-0003. Compiled Shared Contracts, Public Package Exports, and Zod Runtime Validation](./decisions/0003-shared-contracts.md)
- [ADR-0004. Local-Only Execution, Loopback Binding, Private Local Data, and Deferred Authentication](./decisions/0004-local-execution.md)
- [ADR-0005. Initial Text-Based Document Ingestion Scope and Common `SourceDocument` Boundary](./decisions/0005-document-ingestion-scope.md)
- [ADR-0006. Mock-First AI-Provider Strategy and Controlled Provider Evaluation](./decisions/0006-ai-provider-strategy.md)
- [ADR-0007. Educational Domain Architecture, Provisional Module Defaults, and Incremental Contract Releases](./decisions/0007-educational-domain-architecture.md)
- [ADR-0008. Local SQLite and Private File Storage](./decisions/0008-local-persistence.md)
- [ADR-0009. Approved Hybrid Document Ingestion Scope (`DEC-002`) and Shared Ingestion Contracts (`PF-04.2`)](./decisions/0009-hybrid-document-ingestion-contracts.md)
- [ADR-0010. OpenAI-compatible model servers](./decisions/0010-openai-compatible-models.md)
- [ADR-0011. Local accounts and ownership](./decisions/0011-local-accounts-and-ownership.md)
- [ADR-0012. Derived source understanding](./decisions/0012-source-understanding.md)
- [ADR-0013. Assessment handout presentation](./decisions/0013-assessment-handout-presentation.md)
- [ADR-0014. Code blocks in assessments](./decisions/0014-assessment-code-blocks.md)
- [ADR-0015. One teaching visual beside the slide text](./decisions/0015-slide-visuals.md)
- [ADR-0016. Move and resize existing slide boxes](./decisions/0016-slide-boxes.md)
- [ADR-0017. Charts, more diagram structures and callout slides](./decisions/0017-expanded-slide-visuals.md)
