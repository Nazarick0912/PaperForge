# Module 3 Specification — Unified Assessment Editor & Export Engine

## 1. Purpose

Module 3 provides one unified editing, formatting, preview, and export workspace for all structured assessments produced in PaperForge — receiving **examination drafts from Module 1** and **quiz drafts from Module 2**. It ensures educators can refine question structure, wording, ordering (with derived display numbering over independent stable identities), marks, subquestion indentation, supported formatting, and mathematical expressions, verify print layout in an A4 preview, preserve answer keys and marking rubrics in the underlying model, and export clean **PDF** examination papers and **Moodle XML** quizzes.

## 2. Owner and Boundaries

- **Owner**: Module 3 Developer.
- **Frontend boundary**: Assessment editing lives at `/exams/:id` and `/quizzes/:id`. `/editor/:id` redirects to the matching editor.
- **Backend boundary**: `apps/api/src/modules/editor/` serves `/api/v1/assessments`.
- **Shared boundaries**: Module 3 uses `@paperforge/shared`, the browser API client, and shared database and private storage infrastructure. Modules exchange assessments through shared contracts and persistence. Module 4 owns slide deck editing.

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

## 5. Inputs, editing, and outputs

- The editor opens saved exams and quizzes through the canonical `AssessmentSchema`. It edits `PortableContent` paragraphs, emphasis, lists, and inline and block LaTeX alongside question structure, marks, and answer and marking fields.
- Display numbers follow the current structure and order. Stable IDs keep answers, explanations, and rubrics associated with their questions. Source references remain in the saved model, and edits can intentionally diverge from the original blueprint. The provisional design record is [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md).
- **Save** persists the full schema-valid draft to local SQLite. **A4 Print Preview** uses the current unsaved edits and shows the question paper or marking scheme in a sandboxed iframe. Its on-screen pagination can differ from the downloaded PDF.
- Exams and quizzes can download separate question paper and marking scheme PDFs. Quizzes can also export Moodle XML after preflight. Both export paths read the saved assessment.

## 6. Dependencies on Shared Infrastructure and Other Modules

- **Shared contracts.** The editor uses the technically accepted [Phase 02 assessment contracts](../development/phase-02-handover.md#43-module-3--unified-assessment-editor--export-engine-editor) and the shared SQLite assessment repository. PDF rendering uses a disposable browser profile under private `.data/`.
- **Handoff.** A producer can store a canonical assessment through `repositories.assessments.create()` and direct the educator to `/editor/<assessment UUID>`. The Module 1 backend draft generator already writes to that repository. The editor can open persisted records from its picker. Upstream educator-facing transfers from Modules 1 and 2 remain pending.
- **Installed tooling.** React `19.3.1` controls the portable-content fields directly. KaTeX `0.19.1` renders math in the browser and server print template. `playwright-core` `1.66.1` drives an installed Chromium-family browser. The module serializes Moodle XML and validates its structure with `@xmldom/xmldom` `0.9.12`. The PDF verifier reads the downloads with `pdfjs-dist` `6.5.438`.

## 7. Validation and Error-Handling Expectations

- The local-only API validates canonical data, matches the path UUID, and preserves the stored assessment kind. Browser requests use the same origin. POST, PUT, and DELETE require `X-PaperForge-Intent: assessment-editor`. See the [editor API reference](../../apps/api/src/modules/editor/README.md#local-api).
- Invalid LaTeX can be saved in a schema-valid draft. The workspace links each warning to the question or section and field to edit. The preview lists invalid locations, including content hidden in the chosen view.
- PDF and Moodle XML exports reject invalid math with a location in the error response. Moodle preflight also reports format restrictions. Fix blocking issues and acknowledge remaining warnings before exporting.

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

## 10. Editor and export implementation (`DEC-006`)

Sections 5–7 describe the implementation of the provisional direction in ADR-0007. Formal Module 3 acceptance and owner review remain pending.

- For PDF export, install Chrome, Chromium, or Edge in a standard location or set `PDF_BROWSER_PATH` to an absolute executable path. The Windows and Ubuntu CI matrix invokes `pnpm verify:editor-pdf` after the quality gate. It inspects six real A4 PDF downloads, checks both views of a multipage exam with inline and display math, and verifies invalid math rejection.
- Moodle XML maps single-choice MCQ to `multichoice`, true/false to `truefalse`, and exact answers to `shortanswer`. A blank uses `cloze` if its marks are whole and the text fits the supported syntax. Other blanks use `shortanswer` with a visible blank and a preflight warning. Model answers become manually graded `essay` questions with grader guidance. See the [Moodle mappings and limits](../../apps/api/src/modules/editor/README.md#moodle-xml).
- A disposable Moodle 5.1.5 instance (Build 20260608) imported all ten synthetic questions and ran native grading checks. The same fixture passed 70 of 75 assertions before the whitespace correction and 75 of 75 after it. The checks covered imported formatting, feedback, marks, correct and incorrect responses, and saved manual grading. MathJax display and other Moodle versions remain unverified.
- DOCX export (`FR-EDIT-008`) remains deferred.

## 11. Current Implementation Status

- Exam and Quiz Studio edit saved assessments at `/exams/:id` and `/quizzes/:id`. The legacy `/editor` route redirects to the dashboard, and `/editor/:assessmentId` opens the matching studio for a saved assessment. The assessment API supports SQLite save and reload, A4 preview, PDF downloads, and Moodle XML export.
- End-to-end handoff in the upstream workflows and formal acceptance against Section 8 remain pending. The [Phase 02 Handover Guide](../development/phase-02-handover.md) records the separate technical acceptance of the shared contracts.
