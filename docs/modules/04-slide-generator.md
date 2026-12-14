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
2. **Generate & Review Slide Outline**: Module 4 calls the shared AI-provider abstraction to generate a structured slide outline (sections and planned slide titles/objectives). The educator reviews and adjusts the outline before full slide generation.
3. **Generate Modular Slide Deck**: Module 4 generates structured slide content (titles, bullet points, speaker notes or layout metadata as finalized in Phase 02) and saves the deck in local persistence.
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
- **PPTX Export**: The approved `PptxGenJS` dependency runs in `@paperforge/api`. `GET /api/v1/slides/:deckId/export.pptx` renders the saved SQLite snapshot in memory. It exports editable text, lists, and speaker notes for all four layouts and themes. The Standard preview and PPTX share text wrapping, geometry, and continuation pages. A dense slide stays a single editable slide in the deck and can span multiple pages in the preview and exported file. The Large preview uses a separate temporary size.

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

- **Implemented**: Shared deck schemas, editable outline drafts from saved PDF text or sample sources, slide editing, themed preview, simulated selective regeneration, SQLite deck save/reopen, and saved-deck PPTX export. See the [slide API routes](../../apps/api/src/modules/slides/README.md).
- In **Deck contents**, **Add slide** opens blank fields for the chosen layout. Saving inserts the slide after the selected slide. Educators can duplicate a slide or move it within its section, then save the resulting order for PPTX export.
- **PDF-to-PPTX**: Upload a PDF at `/ingestion` and choose **Draft slides from this PDF**. Load the source, select its pages, and enter a deck title. Optional **Topic focus** keywords prioritize matching pages and points when the draft is limited. The outline has up to four editable points per drafted page, with question numbers carried over and the source page cited in speaker notes. Partial extraction warnings stay visible while drafting. Save the reviewed deck before downloading the PPTX.
- PDF drafting removes repeated margin text and recurring numbered footers before selecting content. For recognizable lettered exams, it keeps each question’s subparts and marks together across consecutive selected pages and cites every contributing page. A gap in the selected pages starts a new group.
- **Draft slides from this PDF** joins nearby indented continuations to their original bullets. On comparison pages with consistently aligned native text, it keeps each selected row together in one editable point with both column labels and values.
- **Lecture Summary**: From `/slides`, choose **Upload document** to extract a PDF, DOCX, or PPTX in the shared ingestion workspace. Choose **Use in Lecture Summary** after extraction, or open any saved source from the Lecture Summary library. Review the extracted evidence and warnings, then use the whole source or choose individual segments. The current local drafting rules select text across the lecture, join adjacent wrapped PDF lines, and cite contributing locations in speaker notes. Review the editable outline before saving and exporting the deck.
- PDF lecture drafting uses line height and alignment to rejoin wrapped text, expands common display ligatures, and filters short labels next to unresolved diagrams and repeated fragments of quoted examples. The shared source evidence and extraction warnings remain available for review. The draft keeps citations for the text it uses and flags unreadable symbols.
- Lecture drafts keep aligned PDF rules and examples in the same point. When several points match the topic focus equally, the draft prioritizes the first formal rule within the four-point limit and presents selected points in source order.
- Lecture Summary ranks text locally using the topic focus, heading terms, and signals for definitions, explanations, and evidence. It can keep complete positioned PDF comparison rows together and select useful statements from recognizable code examples. Drafts cite the source segments they use.
- **Edit slide** switches between title and section divider or between title and content and two columns. Existing points and notes carry over, and **Swap columns** reverses the two columns.
- **Pending in this module**: Shared AI generation and regeneration, and using structured visual evidence in slides. Ingestion warnings identify content the shared extraction engine could not recover.
