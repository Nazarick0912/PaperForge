# Module 1 — Exam Question Paper Generator

- **Module**: Module 1 (`exam`)
- **Responsibility**: Source-grounded exam question paper blueprint creation, question generation, and exam paper assembly workflows.
- **Provisional reserved API namespace**: `/api/v1/exams` (provisional until Phase 02 API contract approval)
- **Status**: The backend supports draft creation and selective leaf regeneration. Requests to `/api/v1/exams` still use the standard structured `404` handler.
- **Specification**: See [Module 1 Specification](../../../../../docs/modules/01-exam-generator.md).
- **Integration rules**: Routes and services in this module use approved contracts from `@paperforge/shared` and the shared backend error, AI, document, and persistence services.

## Generate a draft

Compose `createExamDraftGenerator(local.repositories)` with an open local persistence instance. Supply an educator-confirmed blueprint and a nonempty selection of persisted instructional references. The default service writes a draft titled `[Deterministic mock] …` after checking canonical validation, blueprint conformity, and citation eligibility. Its excerpt-based answers and rubrics require educator review. A citation establishes membership in the admitted selection.

The workflow admits up to 32 whole native-text segments and 24,000 UTF-16 code units of text, including compatible legacy snapshots. It rejects oversized selections and canonical draft JSON over 512 KiB. Structured evidence, AI-recovered text, and blueprint structural sources are outside this workflow's instructional evidence capability.

A successful insert through `assessments.create` ends the operation. An existing draft keeps its content if another creation uses the same ID, including a case variant. The draft can be retrieved by ID, and `assessments.save` remains available for updates.

For selective regeneration and the shared quiz and slide service boundaries, see the [educational generation integration guide](../../../../../docs/development/educational-generation.md).
