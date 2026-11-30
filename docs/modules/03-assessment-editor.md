# Module 3 Specification — Unified Assessment Editor & Export Engine

## 1. Purpose

Module 3 provides one unified editing, formatting, preview, and export workspace for all structured assessments produced in PaperForge — receiving **examination drafts from Module 1** and **quiz drafts from Module 2**. It ensures educators can refine question structure, wording, ordering (with derived display numbering over independent stable identities), marks, subquestion indentation, supported formatting, and mathematical expressions, verify print layout in an A4 preview, preserve answer keys and marking rubrics in the underlying model, and export clean **PDF** examination papers and **Moodle XML** quizzes.

## 2. Owner and Boundaries

- **Owner**: Module 3 Developer.
- **Frontend boundary**: `apps/web/src/features/editor/` (route `/editor`).
- **Backend boundary**: `apps/api/src/modules/editor/` (provisional reserved API namespace `/api/v1/assessments`, subject to Phase 02 API contract approval).
- **Shared boundaries**: Must consume `@paperforge/shared`, `apps/web/src/lib/api/`, and planned shared backend infrastructure (`infrastructure/database`, `infrastructure/storage`). Must not import private internals of `exam`, `quiz`, or `slides`. Must not assume responsibility for slide deck editing (which belongs to Module 4).

## 3. User Workflow

1. **Open Assessment Draft**: The educator opens a structured examination draft transferred from Module 1 or a structured quiz draft transferred from Module 2 (or selects a previously saved draft from local persistence).
2. **Edit Content & Structure**: The educator edits question structure, wording, supported rich text formatting, section/question ordering (updating derived display numbering while stable question identities remain independent), subquestion indentation, and mark allocations, and authors or adjusts mathematical expressions.
3. **Review Answers & Rubrics**: The educator inspects and edits paired answer keys, explanations, model answers, and marking rubrics without losing their linkage to the questions.
4. **Inspect Printable A4 Preview**: For printable assessments/examinations, the educator previews how questions, subquestions, math notation, and mark allocations paginate onto A4 pages.
5. **Save & Export**: The educator saves revisions to local persistence and exports:
   - **PDF** for finalized printable examination documents (and optional marking-scheme views as agreed in Phase 02).
   - **Moodle XML** for supported quiz content ready for import into Moodle.
   - _(Optional / Deferred)_ **DOCX** export if implemented and verified in a later phase.

## 4. Functional Requirements

Traced to [System Requirements](../requirements/system-requirements.md) and [Traceability Matrix](../requirements/traceability.md):

- `FR-EDIT-001`: Receive and open structured examination drafts from Module 1 and structured quiz drafts from Module 2 in one unified workspace.
- `FR-EDIT-002`: Support editing question structure, wording, ordering, marks, subquestion indentation, and supported formatting, with display numbering derived from current assessment structure and ordering over independent stable question identities (preserving question-answer, rubric, and marking-scheme associations across reordering without implying an independently editable question-identity field).
- `FR-EDIT-003`: Support mathematical expressions across questions, answers, and marking guides.
- `FR-EDIT-004`: Provide an A4 preview for inspecting printable assessment documents prior to export.
- `FR-EDIT-005`: Preserve answer keys, mark allocations, explanations, and rubric/marking-scheme metadata in the underlying assessment model throughout editing and export.
- `FR-EDIT-006`: Export finalized examination documents to printable PDF format.
- `FR-EDIT-007`: Export supported quiz content to Moodle XML format.
- `FR-EDIT-008` _(Optional / Deferred)_: DOCX export, dependent on later implementation capacity and export verification.

## 5. Expected Inputs, Outputs, and Provisional Design Defaults (`PF-02.1-E`)

> Exact Zod content schemas, editor adapters, API endpoints, and export options belong to `PF-02.3`, `PF-02.5`, and Module 3 implementation decisions and are intentionally not finalized here. The design defaults below are **foundation lead-approved provisional directions** recorded in [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md); individual Module 3 owner review remains pending.

- **Conceptual Inputs**:
  - One canonical assessment family with distinct **examination** (Module 1) and **quiz** (Module 2) variants consumed in one unified editor workspace.
  - Educator edits to question wording, minimal portable rich content, ordering, subquestion indentation, marks, LaTeX math notation, and paired answer/rubric/explanation metadata.
- **Conceptual Outputs & Provisional Defaults**:
  - **Portable Educational Content Boundary**: Minimal portable rich content (**paragraphs**, **emphasis**, **lists**, and **inline/block mathematical expressions** using **LaTeX notation** as initial candidates) stored independently of transient editor-library state.
  - **Stable Identities & Derived Display Numbering**: Stable question/section identities remain independent of display numbering and drive editing and persistence; display numbering is derived from the current assessment structure and ordering rather than implying an independently editable question-identity field. Educational metadata (marks, answers, explanations, rubrics, marking schemes, and available source references) is separated from formatting so question-answer, rubric, and marking-scheme associations survive reordering, editing, and export. Available source references survive editing unless deliberately changed or removed, without implying that educator-modified content remains factually verified.
  - **Intentional Post-Handoff Edits**: Educators may intentionally modify handed-off exam assessments beyond original blueprint constraints without falsely claiming continued conformity to the original blueprint.
  - **A4 Preview & Export Views**: Paginated **A4** examination preview; **separate examination paper and marking scheme export views**; **PDF** examination export; supported **Moodle XML** quiz export with **explicit reporting of unsupported export constructs**; **DOCX** export (`FR-EDIT-008`) remains deferred.

## 6. Dependencies on Shared Infrastructure and Other Modules

- **Shared Contracts (`@paperforge/shared`, Phase 02)**: `PF-02.3` ([`PortableContent`](../contracts/portable-content.md) & [Assessment Foundation](../contracts/assessment-foundation.md) — technically accepted in `PF-02.3-D` / `R1`, module-owner review pending; unlocks core unified editor UI using module-local deterministic substitutes), `PF-02.4` ([Examination Domain Contract](../contracts/exam-domain.md) — technically accepted in `PF-02.4-D` / `PF-02.4-R1-V`, Module 3 owner review pending; canonical `ExamAssessment` for exam/marking-scheme views & PDF export), and `PF-02.5` ([Quiz Domain Contract](../contracts/quiz-domain.md) — technically accepted in `PF-02.5-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS` with `OBS-P02-011`–`014` documentation corrections in `PF-02.5-F`; Module 2 and Module 3 owner review pending; canonical `QuizAssessment` and Moodle XML compatibility boundaries), co-designed with Modules 1, 2, and the foundation lead.
- **Module 1 & Module 2 (Upstream Producers)**: Transfer structured exam and quiz drafts through the shared assessment family persisted via shared local storage.
- **Shared Persistence & Private Storage (`FR-DATA-001`, Phase 03)**: Loads/saves assessment revisions in SQLite (`apps/api/src/infrastructure/database/`) and manages any temporary generated export artifacts safely inside private `.data/` (`apps/api/src/infrastructure/storage/`), strictly outside publicly served static directories.
- **Candidate Libraries (Unresolved — Do Not Install Yet)**:
  - Editing & math candidates: `Tiptap` (rich-text editor) and `KaTeX` (mathematical expression rendering).
  - Export candidates: `Playwright` (HTML-to-PDF rendering for accurate A4/math output) and an XML writer (Moodle XML serialization).
  - All candidate tools remain **candidates**, not finalized dependencies; adoption requires explicit architectural approval and package security review prior to installation.

## 7. Validation and Error-Handling Expectations

- **Schema & Save Validation**: Validate assessment updates against `@paperforge/shared` Zod schemas before persisting; never silently drop answer keys, marks, or rubric metadata during formatting edits.
- **Math Expression Resilience**: Catch malformed mathematical syntax gracefully in the editor and A4 preview with visible educator warnings rather than crashing the editor or producing broken blank pages.
- **Export Preconditions**: Validate export compatibility before generating output (for example, clearly reporting any quiz item format or rich construct that cannot be mapped cleanly to Moodle XML, rather than silently emitting invalid XML).
- **Safe Export File Handling**: Generate temporary export files (if disk-backed) strictly inside private `.data/` paths, sanitize download filenames, and return standard `ApiErrorResponse` JSON errors when export generation fails.

## 8. Acceptance Scenarios

1. **Unified Exam & Quiz Editing**: Given a structured exam draft from Module 1 and a structured quiz draft from Module 2, Module 3 opens both drafts, lets the educator edit question structure, wording, ordering (updating derived display numbering over unchanged stable question identities), subquestion indentation, marks, and supported formatting, and persists changes accurately across reload.
2. **Mathematical Expression Rendering & A4 Preview**: When an educator inserts or edits inline and block mathematical expressions in an examination question, both the editor and the A4 preview render the math cleanly alongside derived display numbering and mark allocations.
3. **Metadata Preservation Across Edits & Reordering**: Editing question wording or reordering items in Module 3 updates derived display numbering while keeping stable question identities intact and preserving associated answer keys, explanations, mark totals, rubrics, and marking-scheme entries in the saved assessment record.
4. **Examination PDF Export**: Triggering PDF export on a reviewed examination draft produces a valid, readable A4 PDF containing formatted sections, questions, subquestions, math notation, and mark allocations.
5. **Quiz Moodle XML Export**: Triggering Moodle XML export on a supported quiz draft produces well-formed Moodle XML encoding the questions, choices, correct answers, and feedback explanations.

## 9. Explicit Exclusions

- Module 3 is **not** responsible for slide deck editing, slide preview, or PPTX export (those belong to Module 4).
- Module 3 does **not** perform document ingestion (`PDF`/`DOCX`/`PPTX` parsing) or primary exam/quiz generation from raw sources (those belong to shared ingestion and Modules 1/2).
- DOCX export is **optional and deferred**; it must not block PDF or Moodle XML delivery.
- Collaborative real-time multi-user editing (CRDT/WebSockets) is out of scope for the local-only prototype.

## 10. Open Decisions (`DEC-006`, subject to `PF-02.3`, `PF-02.5`, and Module 3 implementation)

Provisional design defaults are recorded in Section 5 and [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md) (pending Module 3 owner review). The following remain open:

- Confirmation of candidate rich-text/math libraries (`Tiptap`, `KaTeX`, or alternatives) and implementation of editor/rendering adapters against the technically accepted `PF-02.3` [`PortableContent` Contract](../contracts/portable-content.md) (Module 3 owner review pending).
- Confirmation of `Playwright` (and browser binary footprint/cross-platform Windows setup) vs. lighter PDF generation alternatives for A4 examination paper and marking scheme export views.
- Selection of a dedicated XML writer library and exact Moodle XML serialization / unsupported-construct reporting rules for all Module 2 question types against the technically accepted `PF-02.5` [Quiz Domain Contract](../contracts/quiz-domain.md) (`PF-02.5-D`; Module 2 and Module 3 owner review pending; live Moodle import verification remains open).
- Whether optional DOCX export (`FR-EDIT-008`) will be attempted after core PDF and Moodle XML exports pass acceptance testing.

## 11. Current Implementation Status

- **Implemented**: Placeholder frontend route `/editor` (`apps/web/src/features/editor/EditorPage.tsx`) displaying planned workflow steps and an empty state; reserved backend boundary folder (`apps/api/src/modules/editor/README.md`); shared `@paperforge/shared` contracts technically accepted for common foundation (`PF-02.3`: [`PortableContent`](../contracts/portable-content.md), [Assessment Foundation](../contracts/assessment-foundation.md), `MarkUnits`), examination domain (`PF-02.4`: `ExamAssessment`, `calculateExamAssessmentMarks`), and quiz domain (`PF-02.5`: `QuizAssessment`, `calculateQuizAssessmentMarks`); plus canonical `AssessmentSchema` / `Assessment` union and consolidated handover & export-readiness review technically accepted in `PF-02.8-R1-V` (`OBS-P02-022`–`024` closed; Module 3 owner review remains pending — see [Phase 02 Handover Guide](../development/phase-02-handover.md)).
- **Not implemented**: Rich-text/math editor UI and adapters (`Tiptap`/`KaTeX` candidates open under `DEC-006`), A4 preview, assessment persistence, PDF export, Moodle XML export, optional DOCX export (`FR-EDIT-008`), assessment API routes (provisional namespace `/api/v1/assessments`), and Module 1/2 intake integration. Requests to `/api/v1/assessments` currently return the standard `404` JSON error envelope.
