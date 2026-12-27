# PaperForge roadmap and engineering backlog

The [architecture overview](./architecture/overview.md) describes the current platform. This page tracks remaining acceptance work and records what each foundation phase delivered.

## 1. Open work

- **Contract ratification.** Individual Module 2, 3, and 4 owner ratification of the Phase 02 contracts remains unverified. The Phase 02 handover records the contract-by-contract review scope, including Module 3's review of the exam contract. [Owner review checklist](./development/phase-02-handover.md#7-module-owner-review-checklist)
- **Hybrid ingestion contract review.** The `PF-04.2-R1` corrections landed. The handover still lists independent re-verification (`PF-04.2-R1-V`), final technical acceptance of that milestone, and Module 2, 3, and 4 owner review as pending. [Hybrid ingestion contract coordination](./development/phase-02-handover.md#9-pf-042-shared-hybrid-ingestion-contract-coordination-modules-14)
- **Live Gemini PDF validation.** The `PF-04.4-C` record leaves Fixture A acceptance and Fixtures B and C open. Phase 04 later closed conditionally with separate live checks on synthetic DOCX and PPTX. Preserve that distinction when evaluating live PDF ingestion or new fixtures. [Phase 04 acceptance](./development/pdf-ingestion.md#phase-04-acceptance)
- **Studio and export acceptance.** Exam Studio and Quiz Studio implementation reviews remain pending. End-to-end assessment handoff verification and formal Module 3 acceptance remain open. The Moodle import and grading check covered synthetic questions on Moodle 5.1.5. MathJax display and other Moodle versions remain unverified. PowerPoint and LibreOffice layout compatibility remains an open question. DOCX export is deferred (`DEF-005`). [Exam specification](./modules/01-exam-generator.md#11-current-implementation-status) · [Quiz specification](./modules/02-quiz-generator.md#11-current-implementation-status) · [Editor specification](./modules/03-assessment-editor.md#10-editor-and-export-implementation-dec-006) · [Slide specification](./modules/04-slide-generator.md#10-open-decisions-dec-007)
- **Live Gemini slides.** Normal startup leaves funded and Free Tier Gemini slide generation and refinement disabled. Live slide generation and refinement use an OpenAI-compatible server. [Slide provider settings](./modules/04-slide-generator.md#provider-selection-and-diagnostics)
- **Later feature reviews.** The records for compatible model servers, local accounts, and source understanding list review as pending. Review of the slide visuals by the Module 4 owner is also pending. [ADR-0010](./architecture/decisions/0010-openai-compatible-models.md) · [ADR-0011](./architecture/decisions/0011-local-accounts-and-ownership.md) · [ADR-0012](./architecture/decisions/0012-source-understanding.md) · [ADR-0015](./architecture/decisions/0015-slide-visuals.md) · [ADR-0017](./architecture/decisions/0017-expanded-slide-visuals.md)

### Deferred observations

- **`OBS-45-20`.** Phase 04 retained the unresolved local Windows reliability issue as an accepted exception. Reopen on material recurrence, a reproducible production failure, or a hosted CI regression. [Phase 04 acceptance](./development/pdf-ingestion.md#phase-04-acceptance)
- **Default-port owner check.** Phase 01 Windows acceptance used isolated ports. Confirming startup and shutdown on default ports `3000` and `5173` remains an owner check.
- **Filesystem links and onboarding.** Native link variants remain deferred where the operating system blocks them. Individual teammate onboarding and broader browser, OS, and filesystem coverage remain unverified.

## 2. Milestone history

### Phase 01. Application foundation

`PF-01.1` approved the architecture baseline. `PF-01.2` set up the monorepo, followed by the web shell and initial routes (`PF-01.3`), Hono and HTTP infrastructure (`PF-01.4`), compiled contracts and integrated run modes (`PF-01.5`), and team documentation (`PF-01.6`). `PF-01.7` added lint boundaries, editor type discovery, and CI.

`PF-01.7-CI1` corrected Linux test signal handling. `PF-01.8` accepted revision `4598b66` before Phase 01 merged at `67c5c8e`. The audit covered a fresh Windows clone, hosted Ubuntu and Windows CI, desktop and mobile Chromium, API offline recovery, a Windows junction, and native **Ctrl+C** cleanup on isolated ports. [Phase 01 CI](https://github.com/Nazarick0912/PaperForge/actions/runs/45856446203)

The acceptance closed `OBS-007` and `OBS-008` for TypeScript editor discovery and navigation tests. It closed `OBS-022` through `OBS-026` for browser request cancellation, RFC 850 dates, HTTP `Accept` negotiation, and process signal and cleanup tests.

### Phase 02. Educational contracts

Phase 02 was technically accepted and merged at `2e21e24`. [PR #2](https://github.com/Nazarick0912/PaperForge/pull/2) · [Phase 02 handover](./development/phase-02-handover.md)

| Milestone | Delivered                                                                                                                                                                                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PF-02.1` | Domain architecture, provisional module defaults, and the incremental release plan. [ADR-0007](./architecture/decisions/0007-educational-domain-architecture.md)                                                             |
| `PF-02.2` | Shared source documents and references. [Source document contract](./contracts/source-document.md)                                                                                                                           |
| `PF-02.3` | Portable content, common assessment and question contracts, and mark utilities. [Assessment foundation](./contracts/assessment-foundation.md)                                                                                |
| `PF-02.4` | Exam blueprints, assessments, conformity, and selective replacement. Closed `OBS-P02-009` and `OBS-P02-010`. [Exam domain](./contracts/exam-domain.md)                                                                       |
| `PF-02.5` | Typed quiz questions, generation settings, and conformity. Corrected `OBS-P02-011` through `OBS-P02-014`. [Quiz domain](./contracts/quiz-domain.md)                                                                          |
| `PF-02.6` | Slide outlines, decks, and selective replacement. Corrected `OBS-P02-015` through `OBS-P02-018`. [Slide domain](./contracts/slide-domain.md)                                                                                 |
| `PF-02.7` | Backend service interfaces, scoped source context, and deterministic fixtures. Closed `OBS-P02-019` through `OBS-P02-021` after re-verification. [Service interfaces](./contracts/service-interfaces.md)                     |
| `PF-02.8` | Canonical exam and quiz assessment union, integration tests, and the export-readiness guide. Closed `OBS-P02-022` through `OBS-P02-024` after re-verification. [Assessment foundation](./contracts/assessment-foundation.md) |

### Phases 03 and 04. Persistence and ingestion

Phase 03 merged SQLite repositories, transactional migrations, and private `.data/` storage. It addressed `OBS-001` with SQLite sidecar exclusions. [PR #3](https://github.com/Nazarick0912/PaperForge/pull/3) · [ADR-0008](./architecture/decisions/0008-local-persistence.md)

`PF-04.2-B` introduced structured ingestion evidence, loss warnings, PDF and Office provenance, and scoped source projection under `DEC-002` and `PF42-D01` through `PF42-D06`. `PF-04.2-R1` addressed the seven findings from the initial audit. [ADR-0009](./architecture/decisions/0009-hybrid-document-ingestion-contracts.md) · [Hybrid ingestion contracts](./contracts/source-document.md)

`PF-04.4-B3` merged the hybrid PDF workflow at `bfd0b339`. It integrated supervised extraction, rendered PNG assets, Gemini visual reading, the usage ledger, and the educator upload view. It closed `OBS-P044-005` through `OBS-P044-014`. [PR #6](https://github.com/Nazarick0912/PaperForge/pull/6)

`PF-04.4-C-R2` closed `OBS-P044-015` through `OBS-P044-017`. Live Fixture A hit Gemini's schema complexity limit. `PF-04.4-C-R3` removed `maxItems` from the provider-facing schema and kept the local validator's bounds. [PDF ingestion details](./development/pdf-ingestion.md)

Phase 04 closed with conditional acceptance at `d6da8b4b`. The acceptance record covers native-only academic fixtures, live synthetic Office fixtures, and the limits of those checks. [Phase 04 acceptance](./development/pdf-ingestion.md#phase-04-acceptance)

### Phase 05 and subsequent delivery

Phase 05 introduced deterministic mock generation and controlled Gemini evaluation under `DEC-003`. Later releases added compatible model servers, local accounts, the educator studios and exports, and source readiness, overviews, and passage search. Assessment handouts, code blocks, and slide visuals extend the original domain contracts. [Architecture decision records](./architecture/overview.md#architecture-decision-records)

## 3. Schedule targets

The original plan started in November 2026 and targeted an integrated prototype in December 2026. The university project deadline is late January 2027.
