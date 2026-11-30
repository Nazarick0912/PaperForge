# Module 2 Specification — Interactive Source-Based Quiz Generator

## 1. Purpose

Module 2 helps educators rapidly author formative quizzes grounded in instructional source materials (lecture notes, slides, and readings). It lets educators configure question types and cognitive-level guidance, generates editable structured quiz drafts complete with suggested answers and concise explanations for educator review, and transfers educator-reviewed drafts to Module 3 for unified editing and Moodle XML / assessment export.

> **Scope Clarification**: Despite the historical project title _Interactive Source-Based Quiz Generator_, PaperForge is an **educator authoring tool**. This title does **not** authorize building a full student-facing Learning Management System (LMS), live classroom proctoring engine, student accounts, or gradebook analytics.

## 2. Owner and Boundaries

- **Owner**: Module 2 Developer.
- **Frontend boundary**: `apps/web/src/features/quiz/` (route `/quiz`).
- **Backend boundary**: `apps/api/src/modules/quiz/` (provisional reserved API namespace `/api/v1/quizzes`, subject to Phase 02 API contract approval).
- **Shared boundaries**: Must consume `@paperforge/shared`, `apps/web/src/lib/api/`, and planned shared backend services (`services/documents`, `services/ai`, `infrastructure/database`, `infrastructure/storage`). Must **not** build a separate document ingestion pipeline, separate AI-provider client, or competing assessment export engine.

## 3. User Workflow

1. **Select / Upload Instructional Material**: The educator supplies text-based `PDF`, `DOCX`, or `PPTX` teaching material via the shared `SourceDocument` ingestion workflow.
2. **Configure Quiz Parameters**: The educator chooses desired question count, supported question types (multiple-choice, fill-in-the-blank, True/False, short-answer candidates), and cognitive-level guidance.
3. **Generate Quiz Draft**: Module 2 calls the shared backend AI-provider abstraction with the `SourceDocument` content and configuration to produce a structured quiz draft including suggested answers and explanations.
4. **Educator Review & Refinement**: The educator inspects the editable generated quiz draft, verifies answer correctness and source grounding, reviews any `SourceDocument` extraction warnings, and makes draft edits before handoff or export (item removal, individual question regeneration UX, and educator-only interactive preview remain provisional capabilities whose initial implementation scope stays open under `DEC-005` pending Module 2 owner review; the canonical quiz contract and pure `replaceQuizQuestion` utility are technically accepted in `PF-02.5`).
5. **Transfer to Module 3**: The educator transfers the structured quiz draft to Module 3 for unified formatting, mathematical notation editing, and Moodle XML (or printable assessment) export.

## 4. Functional Requirements

Traced to [System Requirements](../requirements/system-requirements.md) and [Traceability Matrix](../requirements/traceability.md):

- `FR-QUIZ-001`: Generate formative quiz drafts grounded in instructional source materials ingested through the shared `SourceDocument` boundary.
- `FR-QUIZ-002`: Support proposal-identified quiz question type candidates: multiple-choice (MCQ), fill-in-the-blank, True/False, and short-answer items (typed `PF-02.5` schemas technically accepted; Module 2 owner review and `DEC-005` alignment pending).
- `FR-QUIZ-003`: Support educator-selected cognitive-level guidance during quiz generation (`PF-02.5` Bloom's Revised Taxonomy schemas technically accepted; UI controls and `DEC-005` alignment pending).
- `FR-QUIZ-004`: Generate suggested answers and concise explanations for each quiz item.
- `FR-QUIZ-005`: Provide editable generated quiz drafts for educator review before handoff to Module 3 or export, without requiring an elaborate approval-state system. _(Item removal, individual question regeneration UX, and educator-only interactive preview remain provisional capabilities whose initial implementation scope stays open under `DEC-005` pending Module 2 owner review; canonical schemas and pure `replaceQuizQuestion` are technically accepted in `PF-02.5`.)_
- `FR-QUIZ-006`: Transfer structured quiz drafts to Module 3 preserving question types, options, suggested answers, explanations, and item metadata.

## 5. Expected Inputs, Outputs, and Provisional Design Defaults (`PF-02.1-E`)

> Shared quiz domain contracts (`PF-02.5`), backend `QuizGenerationService` interfaces (`PF-02.7`), and canonical `AssessmentSchema` union integration (`PF-02.8`, technically accepted in `PF-02.8-R1-V` with `OBS-P02-022`–`024` closed) are technically accepted, whereas database persistence models, tables, migrations, and storage implementation belong to Phase 03. The design defaults below remain **foundation lead-approved provisional directions** recorded in [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md); individual Module 2 owner review and `DEC-005` workflow alignment remain pending.

- **Conceptual Inputs**:
  - One or more instructional `SourceDocument` items (text-based PDF, DOCX, or PPTX).
  - Quiz generation configuration: target question count, selected initial question types (**MCQ**, **True/False**, **fill-in-the-blank**, **short-answer**), **Bloom's Revised Taxonomy** cognitive-level guidance, and optional topic focus.
- **Conceptual Outputs & Provisional Defaults**:
  - **Structured Quiz Draft (Canonical Assessment Variant)**: Ordered list of typed quiz items with stable question identifiers independent of displayed numbering/order, **editable default allocation of one mark per question**, item-level **Bloom's Revised Taxonomy** cognitive tags, **required generated explanations**, and available source references:
    - **MCQ**: single-correct-answer by default, **four options by default**, with **stable option identifiers**.
    - **True/False**: boolean answer representation.
    - **Fill-in-the-blank**: **single-blank** initially.
    - **Short-answer**: suggested short answers and **accepted alternatives** where applicable.
  - **Educator Authoring Controls**: Editable generated quiz drafts for lightweight educator review without an elaborate approval-state system. Item removal, **individual question regeneration** (validated before atomic replacement while preserving unrelated items), and optional **educator-only interactive preview** (strictly authoring-focused, with no student sessions, enrollment, or gradebook) remain provisional capabilities whose initial implementation scope stays open under `DEC-005` pending Module 2 owner review (the canonical contract and pure `replaceQuizQuestion` utility are technically accepted in `PF-02.5`).
  - **Processing Warnings**: Any source-extraction warnings inherited from `SourceDocument`.
  - **Lossless Module 3 Handoff Record**: Persisted structured quiz draft consumable by Module 3 for unified editing and Moodle XML export.

## 6. Dependencies on Shared Infrastructure and Other Modules

- **Shared Contracts (`@paperforge/shared`, Phase 02)**: `PF-02.2` ([`SourceDocument` Contract](../contracts/source-document.md)) and `PF-02.3` ([`PortableContent`](../contracts/portable-content.md) & [Assessment Foundation](../contracts/assessment-foundation.md), technically accepted; module-owner review pending), plus `PF-02.5` ([Quiz Domain Contract](../contracts/quiz-domain.md) — technically accepted in `PF-02.5-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS` with `OBS-P02-011`–`014` documentation corrections in `PF-02.5-F`; Module 2 and Module 3 owner review pending, providing `QuizGenerationConfig`, typed MCQ/True-False/fill-in-the-blank/short-answer schemas, `QuizAssessment`, and pure mark/conformity/replacement utilities). Module 2 UI and local workflow work may begin using module-local deterministic substitutes once Module 2 owner review aligns on workflow scope.
- **Shared Persistence & Private Storage (`FR-DATA-001`, Phase 03)**: Stores quiz drafts and references locally in SQLite (`apps/api/src/infrastructure/database/`) and `.data/` (`apps/api/src/infrastructure/storage/`).
- **Shared Document Ingestion (`FR-SRC-001`, `FR-SRC-002`, Phase 04; interfaces in `PF-02.7`)**: Supplies `SourceDocument` content, ordered segments, provenance references, and extraction warnings.
- **Shared AI Provider Abstraction (`FR-AI-001`, `FR-AI-002`, Phase 05; interfaces in `PF-02.7`)**: Generates structured quiz drafts and, where confirmed under `DEC-005` scope, provisional individual item regenerations (deterministic mock provider first, then evaluated Gemini provider).
- **Module 3 (Downstream Consumer)**: Receives structured quiz drafts for unified editing and Moodle XML export.

## 7. Validation and Error-Handling Expectations

- **Configuration Validation**: Reject invalid question counts (zero, negative, or exceeding configured bounds), unsupported question types, or empty/missing source documents via Zod validation (`VALIDATION_ERROR`).
- **Question-Type Structural Validation**: Validate AI-generated items at runtime according to their question type (e.g., an MCQ item must include valid options and an identifiable correct option; every item must include a non-empty prompt, suggested answer, and explanation).
- **Extraction Warning Visibility**: Surface `SourceDocument` warnings clearly so educators know if source slides or PDFs had missing/unreadable text before trusting generated items.
- **Standardized Error Responses**: Return standard `ApiErrorResponse` envelopes from the module's approved Phase 02 routes (provisional namespace `/api/v1/quizzes/*`) without leaking raw provider responses or internal stack traces.

## 8. Acceptance Scenarios

1. **Source-Based Quiz Generation (Mock AI First)**: Given an ingested instructional `SourceDocument` and valid configuration (question types + cognitive-level guidance), Module 2 generates a schema-valid quiz draft with suggested answers and explanations for every item.
2. **Multi-Format Question Support**: When the educator requests a mix of approved question types (e.g., multiple-choice, fill-in-the-blank, True/False, short-answer), each generated item adheres to its type-specific structure and renders clearly for educator review.
3. **Invalid AI Output Handling**: If the AI provider returns malformed JSON, an MCQ missing a valid answer choice, or an unrecognized question type, runtime Zod validation rejects the payload and returns a structured error without corrupting saved drafts.
4. **Educator Review & Handoff to Module 3**: After reviewing a generated quiz draft in Module 2, the educator transfers it to Module 3, where all questions, answer choices, suggested answers, and explanations open intact for editing and Moodle XML export.

## 9. Explicit Exclusions

- Module 2 must **not** build a full student-facing LMS, student login/enrollment, live timed quiz runner, automated student grading, or analytics gradebook.
- Module 2 must **not** implement its own `PDF`/`DOCX`/`PPTX` file parser or upload pipeline.
- Module 2 must **not** create a separate AI SDK integration outside the shared backend AI-provider abstraction.
- Module 2 must **not** implement a competing Moodle XML, PDF, or DOCX export engine (assessment export belongs to Module 3).

## 10. Open Decisions (`DEC-005`)

Shared quiz domain contracts and deterministic utilities (`QuizGenerationConfig`, typed MCQ/True-False/fill-in-the-blank/short-answer schemas, literal exact-text matching policy, `QuizAssessment`, mark calculation, generation conformity, and selective question replacement) are technically accepted in `PF-02.5-D` (`ACCEPT WITH NON-BLOCKING OBSERVATIONS`; `OBS-P02-011`–`014` documentation corrections closed in `PF-02.5-F`; see [Quiz Domain Contract](../contracts/quiz-domain.md)). `DEC-005` remains **open** for the following items:

- Module 2 and Module 3 owner review and alignment on the `PF-02.5` quiz domain contracts and Moodle XML compatibility boundaries (live Moodle import and exporter rules remain open under `DEC-006`).
- Initial implementation scope of provisional authoring capabilities (item removal, individual question regeneration UX, and educator-only interactive preview) alongside lightweight in-module editing versus full editing in Module 3.
- Module 2 quiz generation/regeneration service orchestration (`PF-02.7` / Phase 05 AI integration under `DEC-003`) and finalized quiz HTTP API routes (provisional namespace `/api/v1/quizzes`).

## 11. Current Implementation Status

- **Implemented**: Placeholder frontend route `/quiz` (`apps/web/src/features/quiz/QuizPage.tsx`) displaying planned workflow steps and an empty state; reserved backend boundary folder (`apps/api/src/modules/quiz/README.md`); shared quiz domain schemas and pure deterministic utilities in `@paperforge/shared` (technically accepted in `PF-02.5-D`, Module 2 and Module 3 owner review pending — see [Quiz Domain Contract](../contracts/quiz-domain.md)); backend-local `QuizGenerationService`, `DocumentExtractor`, `resolveSourceContext`, and isolated `createServiceFixtures()` ([Backend Service Interfaces](../contracts/service-interfaces.md), technically accepted in `PF-02.7-R1-V`); plus canonical `AssessmentSchema` union integration and handover guidance in [Phase 02 Handover Guide](../development/phase-02-handover.md) (`PF-02.8` technically accepted in `PF-02.8-R1-V` with `OBS-P02-022`–`024` closed; Module 2 owner review pending).
- **Not implemented**: Quiz configuration UI, quiz generation and regeneration services, cognitive-level controls, answer/explanation review UI, Phase 02 quiz API routes (provisional namespace `/api/v1/quizzes`), persistence, and Module 3 handoff. Requests to `/api/v1/quizzes` currently return the standard `404` JSON error envelope.
