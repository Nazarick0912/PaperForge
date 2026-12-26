# Module 4 Specification — Modular Slide Deck Generator

## 1. Purpose

Module 4 helps educators turn instructional source materials into structured, classroom-ready teaching slide decks. Rather than forcing educators to regenerate an entire presentation when only one topic needs revision, Module 4 builds a structured slide outline and modular slide representation, previews the deck in the browser, lets educators edit or regenerate **selected slides or sections** while preserving unselected slides intact, and exports the presentation to **PPTX** from the same saved slide model.

## 2. Owner and Boundaries

- **Owner**: Module 4 Developer.
- **Frontend boundary**: `apps/web/src/features/slides/` (route `/slides`).
- **Backend boundary**: `apps/api/src/modules/slides/` (provisional reserved API namespace `/api/v1/slides`, subject to Phase 02 API contract approval).
- **Shared boundaries**: Must consume `@paperforge/shared`, `apps/web/src/lib/api/`, and planned shared backend services (`services/documents`, `services/ai`, `infrastructure/database`, `infrastructure/storage`). Must not import internals of `exam`, `quiz`, or `editor`. Slide deck editing and PPTX export are owned by Module 4, **not** Module 3.

## 3. User Workflow

1. **Select / Upload Source Material**: The educator supplies text-based `PDF`, `DOCX`, or `PPTX` instructional documents through the shared `SourceDocument` ingestion pipeline.
2. **Generate from evidence**. Choose the complete document or specific segments. Review any extraction gaps. The planner proposes sections, slide titles, summaries and supporting visuals.
3. **Review the outline**. Edit each row before writing the deck. Choose a different visual or **No visual** to keep the slide text-only.
4. **Preview Presentation**: The educator views a browser presentation preview rendered directly from the saved structured slide representation.
5. **Edit or Selectively Regenerate**: The educator manually edits slide text or triggers AI regeneration on **selected slides or sections** of the PaperForge-created deck; all unselected slides remain untouched.
6. **Review & Export PPTX**: After educator review, Module 4 exports the saved slide representation to a `.pptx` file for classroom delivery and optional customization in PowerPoint or compatible tools.

## 4. Functional Requirements

Traced to [System Requirements](../requirements/system-requirements.md) and [Traceability Matrix](../requirements/traceability.md):

- `FR-SLIDE-001`: Generate structured slide outlines and modular teaching slide decks grounded in `SourceDocument` inputs via the shared AI-provider abstraction.
- `FR-SLIDE-002`: Render a browser presentation preview derived from the same saved structured slide representation used for PPTX export.
- `FR-SLIDE-003`: Allow educators to edit or regenerate selected slides or sections of PaperForge-created decks while preserving all unselected slides intact.
- `FR-SLIDE-004`: Keep generated slide outlines and slide decks editable and subject to educator review before export (without implying a separate mandatory approval-state mechanism).
- `FR-SLIDE-005`: Export the saved slide deck representation to PPTX format.

## 5. Expected Inputs, Outputs, and Provisional Design Defaults (`PF-02.1-E`)

> Exact slide schemas, content blocks, layout/theme models, API endpoints, and PPTX mapping details belong to `PF-02.6` and Module 4 implementation and are intentionally not finalized here. The design defaults below are **foundation lead-approved provisional directions** recorded in [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md); individual Module 4 owner review remains pending.

- **Conceptual Inputs**:
  - One or more instructional `SourceDocument` items (text-based PDF, DOCX, or PPTX).
  - Educator deck preferences (topic scope, approximate deck length or section structure, predefined layout/controlled theme selection, and optional revision instructions for selected slides/sections).
  - Educator edits to slide outlines, ordered slide content, and optional speaker notes.
- **Conceptual Outputs & Provisional Defaults**:
  - **Separate Slide Outline & Saved Slide Deck Representations**: Keep the editable planning outline distinct from the canonical saved slide deck.
  - **Canonical Saved Slide Deck**: Uses **stable slide and section identities**, ordered slide content (**titles**, **paragraphs**, and **bullet lists** as initial content scope), **predefined layouts**, **controlled themes**, default **16:9 aspect ratio**, and **optional speaker notes**.
  - **Safe Selective Slide & Section Regeneration**: Preserves selected slide identities, positions, and slide count by default while preserving all unselected slides intact; validates replacement content against `@paperforge/shared` before applying so failed regeneration preserves the original saved deck unchanged.
  - **Single-Model Preview & PPTX Export**: Browser presentation preview and downloadable `.pptx` export consume the **same canonical validated deck**. Arbitrary third-party PPTX reconstruction, complex animation timelines, and embedded video authoring remain deferred or excluded.

## 6. Dependencies on Shared Infrastructure and Other Modules

- **Shared Contracts (`@paperforge/shared`, Phase 02)**: `PF-02.2` ([`SourceDocument` Contract](../contracts/source-document.md)) and `PF-02.6` ([Slide Deck Domain Contract](../contracts/slide-domain.md) — technically accepted in `PF-02.6-D` as `ACCEPT WITH NON-BLOCKING OBSERVATIONS` with `OBS-P02-015`–`018` documentation corrections in `PF-02.6-F`; Module 4 owner review pending, independent of `PF-02.3`–`PF-02.5`). Module 4 UI, preview, and local workflow work may begin using module-local deterministic substitutes once Module 4 owner review aligns on workflow scope.
- **Shared Persistence & Private Storage (`FR-DATA-001`, Phase 03)**: Saves structured slide decks locally in SQLite (`apps/api/src/infrastructure/database/`) and manages any temporary export files safely inside private `.data/` (`apps/api/src/infrastructure/storage/`).
- **Shared Document Ingestion (`FR-SRC-001`, `FR-SRC-002`, Phase 04; interfaces in `PF-02.7`)**: Converts text-based `PDF`/`DOCX`/`PPTX` source materials into normalized `SourceDocument` inputs.
- **Shared AI Provider Abstraction (`FR-AI-001`, `FR-AI-002`, Phase 05; interfaces in `PF-02.7`)**: Generates outlines, initial slide decks, and selective slide/section regenerations (deterministic mock provider first, then evaluated Gemini provider).
- **Slide layout**: `slidePresentation` in `@paperforge/shared` turns each slide into text boxes, and the studio preview and the exporter both draw those boxes. It is the only place that wraps text, picks type sizes and adds continuation pages. Wrapping uses the exact character widths of the theme fonts, from a table written by `packages/shared/scripts/slide-font-widths.mjs`. PowerPoint kerns some letter pairs, so it can fit one more word on a line than the preview does. It never needs an extra line. Little text gets larger type and more space. A dense slide stays one editable slide in the deck and continues on extra pages in the preview and the exported file.
- **PPTX Export**: The approved `PptxGenJS` dependency runs in `@paperforge/api`. `GET /api/v1/slides/:deckId/export.pptx` renders the saved SQLite snapshot in memory. Titles, body text, columns and the footer are placeholders on four named layouts. Each one is a single text box with real paragraphs and lists, so edited text reflows and theme fonts and colours can be changed in PowerPoint. Every slide has a number. The optional `footer` of the deck repeats on every slide. New decks start with the course code there.

## 7. Validation and Error-Handling Expectations

- **Schema Validation**: Validate slide outlines, deck edits, selective regeneration targets, and AI provider outputs at runtime against Phase 02 `@paperforge/shared` Zod schemas.
- **Selective-Regeneration Guardrails**: Reject regeneration requests targeting nonexistent slide or section IDs (`NOT_FOUND` / `VALIDATION_ERROR`); guarantee atomic replacement so a failed regeneration leaves the existing saved deck intact.
- **Common Representation Integrity**: Ensure browser preview and PPTX export read from the same validated saved slide model so exported decks do not diverge from what the educator reviewed.
- **Source Warning Transparency**: Display `SourceDocument` processing warnings (e.g., skipped images/diagrams from source PDFs) clearly alongside outline and deck generation.
- **Standardized Errors**: Return standard `ApiErrorResponse` JSON errors from the module's approved Phase 02 routes (provisional namespace `/api/v1/slides/*`) without leaking internal details.

## 8. Acceptance Scenarios

1. **Source-Based Outline & Deck Generation**: Given an ingested instructional `SourceDocument`, Module 4 generates (using the mock AI provider first) an editable slide outline and expands it into a saved structured slide deck with browser preview.
2. **Sectional Regeneration Preserves Unselected Slides**: In a PaperForge-created deck containing multiple sections/slides, when the educator regenerates Section 2 (or Slide 3), only the selected target slides change; all unselected slides retain their exact saved titles, content, and ordering.
3. **Preview-to-Export Consistency**: After an educator edits a slide's heading and bullet points in Module 4, both the browser presentation preview and the exported `.pptx` file reflect the updated saved slide content.
4. **Failed Regeneration Safety**: If the AI provider returns malformed output during a selective slide regeneration, runtime Zod validation rejects the response, reports a structured error, and preserves the prior saved slides without data loss.

## 9. Explicit Exclusions

- **No arbitrary third-party PPTX round-trip editing**: Initial sectional regeneration applies to **decks created within PaperForge**. Do **not** assume arbitrary existing third-party `.pptx` decks (with complex masters, animations, SmartArt, charts, or custom fonts) can be imported, fully reconstructed, and re-exported without loss. _(Text-based PPTX files may still be ingested as text `SourceDocument` references via shared ingestion.)_
- Module 4 does **not** use Module 3 for slide editing or export; Module 3 is exclusively for assessments (exams and quizzes).
- Module 4 does **not** implement a separate `PDF`/`DOCX`/`PPTX` ingestion pipeline or separate AI-provider client.
- Complex animation timelines, embedded video authoring, or real-time multi-user presentation co-editing are out of scope.

## 10. Open Decisions (`DEC-007`)

Shared slide deck domain contracts and deterministic utilities (`SlideGenerationConfig`, `SlideOutline`, `SlideDeck`, `SlideSection`, four discriminated semantic layouts, math-free `SlideContent`, `"16:9"` aspect ratio, four semantic theme IDs, plain `speakerNotes`, `checkSlideOutlineConformity`, `replaceSlide`, and `replaceSlideSection`) are technically accepted in `PF-02.6-D` (`ACCEPT WITH NON-BLOCKING OBSERVATIONS`; `OBS-P02-015`–`018` documentation corrections closed in `PF-02.6-F`; see [Slide Deck Domain Contract](../contracts/slide-domain.md)). `DEC-007` remains **open** for the following items:

- Module 4 owner review and alignment on the `PF-02.6` slide domain contracts and preview/export boundaries.
- Concrete visual theme design tokens (color palettes, font stacks, margins, slide-master coordinates), browser preview implementation, text-overflow diagnostics, and cross-view rendering consistency.
- Preview/export layout fidelity for unusually dense slides and compatibility differences between PowerPoint and LibreOffice.
- Scope of any future partial import capability for existing PPTX decks beyond text-only `SourceDocument` extraction.

## 11. Current Implementation Status

Slide Studio uses `/slides` for the library, `/slides/new` to compose and review an outline, and `/slides/:id` to edit a saved deck. Choose source material and draft an outline. **Automatic** lets the configured OpenAI-compatible model choose the length from the material, topic focus, and learning objectives. Turn it off to request an exact count from 1 to 100. Both modes let you review, add, and remove slides before generation. If full coverage would take more than 100 slides, the outline suggests splitting the material. The review names selected sources that no slide cites. Without a topic focus, the planner asks once for coverage of omitted material if at least a quarter of the blocks are missing. After correction attempts, Automatic drops repeated slides. An exact request with unresolved repeats asks the lecturer to lower the count or choose Automatic.

The studio writes up to 12 slides per batch, with at most two batches in progress. **Cancel** stops outstanding requests. **Retry** writes only missing or changed slides. The browser keeps finished slides with the draft in session storage when space allows. Renaming the deck or reordering slides within a section preserves them. Changing a section title or its objectives updates the slides in that section. Added slides draw evidence from a search for their title and summary within the selected material.

New decks can have up to 100 slides. Older decks above the limit can still open, save, and export. The limit counts editable slides. Long text can still produce continuation pages in PowerPoint. In the editor, refine cited slides, keep or revert a proposal, save the deck, and export PowerPoint.

### Teaching visuals

A content, two-column or callout slide can hold one [visual](../architecture/decisions/0015-slide-visuals.md). It can be a figure, table, [chart](../architecture/decisions/0017-expanded-slide-visuals.md), diagram, code excerpt or formula. A diagram shows a process, hierarchy, cycle, network, timeline or comparison. A callout slide presents one statement and an optional explanation. During outline review, check the figure thumbnail or edit the description of any other visual. Changing a suggestion rewrites only that slide. If the writer cannot verify a visual after correction, it tries a table or a simpler diagram from the same passages. If that fails too, the editor lists the affected slide numbers and keeps their text.

Use **Add visual** or **Edit visual** in the editor. Select a chart to change its type, titles, names and numbers. Select a diagram to change its labels and links. On a phone, the same fields open below the slide. **Refine** follows the selection. Text offers wording changes and, when the points suit it, a table, chart or diagram. A table, chart or diagram offers other forms, diagram styles and a simpler version. Wording changes keep the visual and its citations. A new visual uses only the cited passages and passes the same checks as a generated one. If it fails, the editor says why and the slide stays as it was. When a change replaces or removes a visual, speaker notes lose the sentences that depended on it. Typed requests for a visual are recognised in English; other text is treated as a wording change. With the text selected, a request that only mentions the visual never removes or simplifies it. A cycle needs a source that says the steps repeat. Finish or revert an invalid visual edit before refining. Switching to a title or section layout warns before removing it. The other layouts keep it. The preview and export share the page layout and source credits. PowerPoint embeds verified source images, native tables and charts, editable diagram shapes, monospaced code and Office equations. Check permission to share each source image before distributing the deck. Missing images, unsupported maths or content that cannot fit legibly block export and identify the slide.

### Provider selection and diagnostics

A configured Gemini slide transport can also plan and write reviewed outlines with explicit permission to send the selected text. Gemini requests run one at a time. Startup does not install that transport from flags alone. Direct Gemini generation requires both the shared Gemini provider and a matching Slides mode. Slide flags alone cannot override mock mode. Shared configuration currently couples Gemini selection to examination authorization. Do not enable examination generation just to use Slides. Coordinate live settings with the foundation lead. The funded transport reserves against the existing ledger. A full deck or revision can exceed its run limit before dispatch. Keep the cap in place.

- Use a billing-disabled project in [Google AI Studio](https://aistudio.google.com/projects). Set `GEMINI_API_KEY` and `PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED=true` in `apps/api/.env`, keep the funded Slides flag off, and restart the API. The app cannot verify billing status from the key. Use material appropriate for [Google's unpaid-service terms](https://aistudio.google.com/docs/terms#data-use-unpaid). The free-tier transport uses [Gemini 3.5 Flash-Lite](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) with no paid fallback. Vision extraction has separate settings.
- One request covers the whole deck when it fits. The server measures serialized evidence locally, targets 240,000 bytes per batch, and prefers heading, page, slide and paragraph boundaries. Long prose can split across batches. Structured observations stay intact. Free-tier generation supports up to 24 sequential batches, 60 slides per batch, and 100 slides per deck. A revision can select up to 60 slides.
- The funded pilot allows **one dispatch per operation** with the existing RM8 run ceiling and shared monthly balance. Multi-batch work stops before the first dispatch. Reviewed outlines and their decks are limited to 12 slides in this mode. An invalid visual leaves the original text with an omission notice. Neither planning nor writing automatically retries a funded request. A retry of identical material uses the same single-use ledger binding for 15 minutes within the running API process. After a restart or expiry the shared monthly accounting still applies. A confirmed dispatch with unknown usage keeps its reservation until reconciliation.
- Combined output and thinking budgets are 512 tokens for wording, 512 plus 320 per selected slide for revision, and 1,024 plus 384 per requested slide for generation (24,576 for automatic coverage). The transport checks the model limit before dispatch and uses the same allocation for the SDK and funded reservation. The shared projection reserves the model input ceiling. Narrow the selection or use the mock if the budget cannot cover it.
- Numeric checks compare generated values with cited evidence before accepting structured or uncertain content. Preserve signs, trailing zeros, percentages and units. The model must mark estimates and uncertain numbers with ≈. Uncertainty follows the item it was recorded on, so a chart or a page note does not make a cleanly read table approximate. An exact value wins over an estimate of the same number in the same unit. Review labels and relationships manually. A text check cannot prove a claim or detect every unit substitution.
- Invalid JSON, incomplete output, mismatched counts, unknown citations and duplicate replacement IDs stop the operation. A 15-minute, 32-entry in-memory cache reuses validated batches, including when retrying after a later failure. A failed save can be retried separately.
- Check `slides.gemini` in API logs for request number, model, attempt, status and reported token counts. Missing usage stays unknown. Free-tier HTTP 429 starts a one-minute cooldown. Check project quotas if it persists. HTTP 502, 503 or 504 can trigger one delayed retry. Check credentials and model access on client errors. These errors are separate from extraction warnings.

### Removing an uploaded document

`DELETE /api/v1/sources/:sourceId` accepts the full document UUID of a PDF, DOCX or PPTX uploaded by the signed-in educator. It removes the workspace copy, extracted text and retained visuals. The original file on the educator's computer stays intact.

Open the document in the Source Library. Choose **Delete source**, then **Confirm deletion**.

PaperForge pauses deletion during ingestion and slide generation, revision or saving. A saved presentation, quiz, examination, confirmed exam plan or usage record that refers to the document prevents deletion. The error names up to three items the educator owns and counts the rest.

Unconfirmed exam plans extracted from the document need a second confirmation. The first request returns `409` with an `X-PaperForge-Unconfirmed-Plans` header that identifies the plans and their revisions. Repeat the request with that header value to delete the document and those plans in one transaction. If the plans have changed, PaperForge deletes nothing and returns a new warning.

SQLite commits the change before private files are removed, so a failed transaction leaves the files intact. A cleanup warning means a maintainer should check for unlinked private files. Unsaved work in other tabs is outside the saved-work check.

Saving a deck checks its deck, section and slide citations in the same SQLite transaction as the save. If a cited document or segment is missing, PaperForge keeps your edits in the current view and asks you to regenerate the draft using sources from the Source library. Older saved decks with missing citations remain available to open and export.

This action assumes a single operator with one local PaperForge server per workspace. The server requires the configured loopback host, matching browser origin and ingestion intent. These checks cannot distinguish people sharing a running workspace or isolate other local processes. Before multi-user deployment, require authenticated document-level management permissions, track operations across workers and extend reference checks to any new stores for saved work.
