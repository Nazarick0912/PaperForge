# Module 1 Specification — Exam Question Paper Generator

## 1. Purpose

Module 1 helps educators create structured examination question papers and paired draft marking schemes grounded in course materials and institutional paper structures. Rather than generating unstructured exam text from scratch, Module 1 extracts an editable structural **examination blueprint** from a past-year examination reference paper, lets the educator verify or adjust that blueprint, generates aligned questions and marking guidance from instructional sources, supports regenerating individual questions without losing the rest of the paper, and hands the structured draft to Module 3 for final editing, A4 preview, and PDF export.

## 2. Owner and Boundaries

- **Owner**: Module 1 Developer (who also coordinates shared foundation work across the team).
- **Frontend boundary**: `apps/web/src/features/exam/` (route `/exams`).
- **Backend boundary**: `apps/api/src/modules/exam/` (provisional reserved API namespace `/api/v1/exams`, subject to Phase 02 API contract approval).
- **Shared boundaries**: Must consume `@paperforge/shared`, `apps/web/src/lib/api/`, and planned shared backend services (`services/documents`, `services/ai`, `infrastructure/database`, `infrastructure/storage`). Must not import internals of `quiz`, `editor`, or `slides`.

## 3. User Workflow

1. **Upload / Select Reference Inputs**: The educator supplies instructional source documents (e.g., lecture notes, syllabus, readings) and optionally a past-year examination paper through the shared document ingestion workflow.
2. **Extract Blueprint**: Module 1 analyzes the past-year reference `SourceDocument` to produce a structured, editable examination blueprint (sections, question/subquestion hierarchy, and mark allocations), surfacing any ingestion or extraction warnings.
3. **Review, Optionally Adjust & Confirm Blueprint**: The educator reviews the extracted or educator-authored blueprint with any relevant extraction warnings visible, adjusts sections, question counts, subquestions, mark weights, and target difficulty settings where necessary (adjustment is not required when the blueprint is already correct), and confirms a valid blueprint before generation.
   - In a manual structure, questions of 15 marks or more start as three parts. The educator can change the number of parts, set each part's marks, or choose a single question. Part marks always add up to the question's marks.
   - `Balanced` compares each question's marks with the paper's average. Shorter questions are easy or medium, longer ones medium or hard, and average ones cycle through all three. Parts follow their whole question, easiest first.
4. **Generate Draft Examination & Marking Scheme**: Using the confirmed blueprint, ingested instructional sources, and selected difficulty parameters, Module 1 invokes the shared AI provider to draft structured examination questions paired with draft marking schemes, model answers, and rubrics.
5. **Validate & Refine**: Module 1 validates question counts and section/total mark sums against the blueprint. The educator reviews generated questions and can trigger **individual-question regeneration** for any unsatisfactory item while preserving all other questions.
6. **Transfer to Module 3**: Once satisfied with the draft, the educator sends the structured examination draft (including marks and marking-scheme/rubric data) to Module 3 for rich editing, math formatting, A4 print preview, and PDF export.

## 4. Functional Requirements

Traced to [System Requirements](../requirements/system-requirements.md) and [Traceability Matrix](../requirements/traceability.md):

- `FR-EXAM-001`: Accept instructional source documents and past-year reference examination papers via the shared `SourceDocument` ingestion boundary.
- `FR-EXAM-002`: Extract an editable structural examination blueprint capturing section structure, question/subquestion hierarchies, and mark distributions without assuming fixed Sections A/B/C, fixed question counts, or fixed total marks.
- `FR-EXAM-003`: Allow educators to review (with relevant extraction warnings visible) and, where necessary, adjust an extracted or educator-authored examination blueprint, and require confirmation of a valid blueprint before examination generation (without requiring adjustment when the blueprint is already correct).
- `FR-EXAM-004`: Generate structured examination questions grounded in `SourceDocument` content, the confirmed blueprint, and selected difficulty parameters via the shared AI abstraction.
- `FR-EXAM-005`: Generate paired draft marking schemes, model answers, and grading rubrics aligned to generated questions and marks.
- `FR-EXAM-006`: Support individual-question regeneration (updating the targeted question and its marking entry while preserving all unselected questions).
- `FR-EXAM-007`: Validate question/subquestion counts and section/total mark consistency against the confirmed blueprint.
- `FR-EXAM-008`: Transfer structured examination drafts to Module 3 without losing marks, subquestion hierarchy, or marking-scheme/rubric information.

## 5. Expected Inputs, Outputs, and Provisional Design Defaults (`PF-02.1-E`)

> Exact educational domain Zod schemas, field names, API transport contracts, and applicable service interfaces are defined during Phase 02 (`PF-02.2` for the shared `SourceDocument` contract, `PF-02.3` for unified assessment contracts, `PF-02.4` for examination domain contracts, and `PF-02.7` for core service interfaces), whereas database persistence models, tables, migrations, and storage implementation belong to Phase 03; none of these are finalized here. The design defaults below are **foundation lead-approved provisional directions** recorded in [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md) (individual module-owner review for affected downstream modules remains pending).

- **Conceptual Inputs**:
  - One or more instructional `SourceDocument` items (syllabuses, lecture notes, readings — providing educational grounding).
  - Optional past-year examination reference `SourceDocument` (providing structural reference only, separated from instructional grounding) or an **educator-authored blueprint** as an alternative.
  - Mandatory educator-confirmed blueprint structure prior to generation (flexible sections, hierarchical questions and subquestions, mark allocations).
  - Difficulty configuration, Bloom's cognitive metadata, and optional single-question regeneration instructions.
- **Conceptual Outputs**:
  - **Separate Editable Examination Blueprint**: Modeled separately from generated assessments; represents flexible sections, hierarchical questions/subquestions, compulsory questions, simple equal-mark choose-N-of-M optional groups (initial scope), and mark distributions. Document extraction (`FR-SRC-001`) and blueprint interpretation are separate responsibilities.
  - **Structured Examination Draft (Canonical Assessment Variant)**: Uses stable entity identifiers independent of displayed numbering/order, deterministic mark-allocation validation, `Easy`/`Medium`/`Hard` difficulty candidates, and Bloom's Revised Taxonomy as cognitive metadata separate from difficulty.
  - **Paired Draft Marking Scheme**: Model answers and question-linked marking criteria/rubrics. Selective regeneration atomically replaces target question content and its paired marking guidance after validation, preserving target identity, position, and allocated marks by default while leaving unrelated questions untouched.
  - **Module 3 Handoff Record**: Persisted structured examination draft consumable by Module 3; intentional post-handoff edits in Module 3 are permitted without falsely claiming continued conformity to the original blueprint.

## 6. Dependencies on Shared Infrastructure and Other Modules

- **Shared Contracts (`@paperforge/shared`, Phase 02)**: `PF-02.2` ([`SourceDocument` Contract](../contracts/source-document.md)), `PF-02.3` ([`PortableContent`](../contracts/portable-content.md) & [Assessment Foundation](../contracts/assessment-foundation.md)), and `PF-02.4` ([Examination Domain Contract](../contracts/exam-domain.md) — technically accepted in `PF-02.4-D` / `PF-02.4-R1-V`; Module 3 owner review pending). Module 1 UI and local workflow work may begin using module-local deterministic substitutes.
- **Shared Persistence & Private Storage (`FR-DATA-001`, Phase 03)**: Required to store blueprints, examination drafts, and source references locally in SQLite (`apps/api/src/infrastructure/database/`) and `.data/` (`apps/api/src/infrastructure/storage/`).
- **Shared Document Ingestion (`FR-SRC-001`, `FR-SRC-002`, Phase 04; interfaces in `PF-02.7`)**: Converts text-based `PDF`/`DOCX`/`PPTX` source and optional past-year papers into normalized `SourceDocument` inputs.
- **Shared AI Provider Abstraction (`FR-AI-001`, `FR-AI-002`, Phase 05; interfaces in `PF-02.7`)**: Supports blueprint extraction assistance (if AI-assisted), exam question drafting, marking-scheme drafting, and single-question regeneration (mock provider first, then evaluated Gemini provider).
- **Module 3 (Downstream Consumer)**: Receives structured examination drafts for editing, A4 preview, and PDF export.

## 7. Validation and Error-Handling Expectations

- **Blueprint Integrity**: Reject blueprints with non-positive or missing mark allocations, empty section lists, or inconsistent subquestion-to-question mark sums; surface clear inline educator feedback rather than silently altering marks.
- **Generated Draft Consistency**: Validate all AI-generated drafts against Phase 02 `@paperforge/shared` Zod schemas and verify that generated question counts and section/total marks match the confirmed blueprint.
- **Partial Extraction Warnings**: Surface `SourceDocument` processing warnings (e.g., unreadable scanned pages or omitted figures in a past paper) clearly to the educator during blueprint review.
- **API Error Conventions**: Return standardized `ApiErrorResponse` envelopes from the module's approved Phase 02 routes (provisional namespace `/api/v1/exams/*`) (`VALIDATION_ERROR`, `NOT_FOUND`, `INTERNAL_ERROR`, etc.) without exposing raw stack traces or provider internals.

## 8. Acceptance Scenarios

1. **Flexible Blueprint Extraction & Adjustment**: Given a non-confidential sample past-year paper that uses a custom structure (for example, two parts totaling 60 marks rather than Sections A/B/C totaling 100 marks), Module 1 extracts an editable blueprint matching the paper's actual hierarchy and lets the educator modify question counts and marks before confirming.
2. **Blueprint-Aligned Exam & Marking Scheme Generation**: Given an instructional `SourceDocument`, a confirmed blueprint, and a selected difficulty level, Module 1 produces (using the mock AI provider first) a schema-valid examination draft whose question counts and mark totals match the blueprint, paired with a draft marking scheme/rubric for every question.
3. **Individual-Question Regeneration Isolation**: When the educator regenerates Question 2(b) in a multi-question draft, Question 2(b) and its paired marking entry are updated while all other questions, subquestions, and mark allocations remain unchanged.
4. **Mark-Total Mismatch Detection**: If a blueprint adjustment or malformed AI response causes subquestion marks or total marks to diverge from expected totals, Module 1 flags the validation error explicitly instead of silently passing an inconsistent draft to Module 3.
5. **Handoff to Module 3**: An educator transfers a confirmed examination draft from Module 1 to Module 3, and Module 3 loads the complete section/question/subquestion hierarchy, marks, and marking-scheme metadata intact.

## 9. Explicit Exclusions

- Module 1 does **not** assume a fixed institutional template (such as mandatory Sections A/B/C, fixed question counts, or a fixed 100-mark total).
- Module 1 does **not** own rich WYSIWYG document editing, A4 print layout preview, or final PDF/DOCX export (those belong to Module 3).
- Module 1 does **not** implement its own PDF/DOCX/PPTX parser, standalone AI SDK client, or OCR/diagram-parsing pipeline.
- Module 1 does **not** publish or distribute examinations directly to students or perform institutional approval workflows.

## 10. Open Decisions (`DEC-004`, Open — Contracts Technically Accepted; Operational Decisions Open)

Shared examination domain contracts (`ExamBlueprintCandidate`, `ExamBlueprint`, `ExamAssessment`, fixed 3-level hierarchy, exact hundredths `BigInt` aggregates, section-level optional policies, descriptive/criteria marking guidance, blueprint conformity, and selective leaf replacement) are technically accepted in `PF-02.4-D` / `PF-02.4-R1-V` ([Examination Domain Contract](../contracts/exam-domain.md); Module 3 owner review remains pending). `DEC-004` remains **open** for:

- Module 3 owner review of the shared examination contract.
- PF-06.1 establishes [offline interpretation and issue handling](../development/educational-generation.md#offline-blueprint-extraction). PF-06.2 covers AI-assisted extraction and structured provider integration.
- AI prompt/generation orchestration, educator confirmation UX, and operational handling of questions referencing unextracted diagrams, tables, or visual figures (`DEF-002`).
- Module 1 HTTP API contracts and endpoint registration (provisional namespace `/api/v1/exams`, deferred to Module 1 feature implementation; backend service interfaces `ExamBlueprintExtractor` and `ExamGenerationService` are technically accepted in `PF-02.7-R1-V` with `OBS-P02-019`–`021` closed and module-owner review pending — see [Backend Service Interfaces](../contracts/service-interfaces.md)).

## 11. Current Implementation Status

- **Implemented (`PF-06.3`, accepted; extended in `PF-06.4A`, pending independent acceptance)**:
  - Educator-facing exam blueprint review & lifecycle workspace at `/exam` (`apps/web/src/features/exam/`) reusing the shared `SourceLibrary` and `SourceInspection` components, supporting whole-document selection, abortable deterministic offline extraction (both unsaved preview and server-owned durable draft creation), saved/unsaved revision tracking, resumable saved drafts, auditable historical finding review decisions with outdated-decision detection after relevant edits, backend-driven confirmation eligibility checks, explicit confirmation, and a read-only immutable confirmed blueprint view.
  - Local-only HTTP routes under `/api/v1/exams` (`apps/api/src/modules/exam/routes.ts`): read-only `POST /blueprint-candidates/extract`, durable draft routes (`POST/GET /blueprint-drafts`, `GET/PUT /blueprint-drafts/:draftId`, `POST /blueprint-drafts/:draftId/confirm`), and read-only confirmed blueprint routes (`GET /blueprints`, `GET /blueprints/:blueprintId`).
  - SQLite schema `v8` (`exam_blueprint_drafts`, `exam_blueprint_confirmations`, monotonic revision & immutability triggers, `ON DELETE RESTRICT` source-document foreign keys with typed `SourceDocumentInUseError` deletion guard) and additive `@paperforge/shared` exam lifecycle contracts (`212` runtime exports; all `179` prior exports unchanged).
- The [backend exam workflows](../../apps/api/src/modules/exam/README.md) extract candidates from one saved reference paper, manage durable blueprint drafts and immutable confirmed snapshots, generate and persist assessment drafts from confirmed blueprints, and return unsaved selective leaf revisions.
- **Deferred to `PF-06.4B` and later**: Linking confirmed blueprints to exam generation and selective regeneration in the `/exams` UI (`PF-06.4B`), live Gemini blueprint extraction (`PF-06.2B`), and Module 3 handoff. Unimplemented routes under `/api/v1/exams` (including `GET /api/v1/exams`) continue to return the standard `404` JSON error envelope.
