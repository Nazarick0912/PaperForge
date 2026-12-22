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
2. **Generate from evidence**. Choose the complete document or specific segments. Review any extraction gaps. Gemini plans the sections and writes the slides together.
3. **Review the outline**. The browser saves the validated deck locally and derives an editable outline from the current snapshot. Review section titles and summaries without another provider request.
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

### Generate and customize a teaching deck

When the shared provider is unset or set to `mock`, the Slides page opens **Lecture Summary** directly. Choose a source and select **Draft outline**. The title defaults to the file name. Local drafting covers up to 24 slides by default, including the cover. Enter a larger target for more coverage. The optional backend mock has separate input limits. Neither path needs external credentials.

1. Open `/slides` or follow a slide link from ingestion. Choose a saved PDF, DOCX or PPTX from the source library. By default the generator reads all canonical segments in document order. **Successful** means extraction found usable material without warnings. **Completed with limitations** allows generation from the available content. Choosing **Generate deck with AI** confirms that choice. **Failed** means that the file needs to be replaced or processing needs to be retried before generation.

   The upload and slide review screens show distinct recorded pages (slides for PPTX, paragraphs for DOCX), words from canonical text, and affected locations. These counts can exclude blank pages with no recorded evidence. Unlocated warnings are flagged separately. Each issue appears once per category with the affected locations grouped together. **Advanced details** opens the original warnings and extracted evidence. The existing source retrieval response includes an optional `extractionSummary` computed on the server. The UI uses the same deterministic calculation for local samples and older responses. No AI is involved in this review.

2. When live generation is available, set any preferences, then choose **Generate deck with AI**. The server keeps a file-derived default title local and sends custom titles as part of the lesson settings. It resolves selected evidence from SQLite and sends structured observations once, including table cells, chart labels, exact values, estimates and their basis. It retains source locations, uncertainty, limitations and loss categories. Private notes, auxiliary content, interpretations, raw files and images stay local.
3. Review the saved deck using **Review outline**, **Edit titles**, **Edit slide** and **Slide design**. Source locations appear in speaker notes. Check factual accuracy against those sources. Citation validation checks the admitted segment IDs and cannot establish the truth of every generated claim.
4. Choose **Customize with AI**. Select the current slide, a section or numbers such as `1, 3–5`. Enter instructions or use **Simplify**, **Add detail** or **Add an example**. Only visible content of selected slides and their cited segments goes to Gemini with the instructions. Compare the current and proposed slides. **Apply changes** updates the whole selection and preserves speaker notes. **Discard changes** returns to the instructions without changing the deck. Check formatting on rewritten content and verify that the retained notes still match the revised slides. Use **Save deck** before **Download PPTX**.
5. Keep the saved URL to reopen the deck. Outline review, layout, preview, editing, saving and export are local.

### Provider selection and diagnostics

Live routes require both the shared Gemini provider and a matching Slides mode. Slide flags alone cannot override mock mode. Shared configuration currently couples Gemini selection to examination authorization. Do not enable examination generation just to use Slides. Coordinate live settings with the foundation lead. The funded transport reserves against the existing ledger. A full deck or revision can exceed its run limit before dispatch. Keep the cap in place and use local drafting when a reservation is refused.

- Use a billing-disabled project in [Google AI Studio](https://aistudio.google.com/projects). Set `GEMINI_API_KEY` and `PAPERFORGE_SLIDES_GEMINI_FREE_TIER_ENABLED=true` in `apps/api/.env`, keep the funded Slides flag off, and restart the API. The app cannot verify billing status from the key. Use material appropriate for [Google's unpaid-service terms](https://aistudio.google.com/docs/terms#data-use-unpaid). The free-tier transport uses [Gemini 3.5 Flash-Lite](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) with no paid fallback. Vision extraction has separate settings.
- One request covers the whole deck when it fits. The server measures serialized evidence locally, targets 240,000 bytes per batch, and prefers heading, page, slide and paragraph boundaries. Long prose can split across batches. Structured observations stay intact. Free-tier generation supports up to 24 sequential batches and 60 slides per batch. A revision can select up to 60 slides.
- The funded pilot allows **one dispatch per operation** with the existing RM8 run ceiling and shared monthly balance. Multi-batch work stops before the first dispatch. A retry of identical material uses the same single-use ledger binding for 15 minutes within the running API process. After a restart or expiry the shared monthly accounting still applies. A confirmed dispatch with unknown usage keeps its reservation until reconciliation.
- Combined output and thinking budgets are 512 tokens for wording, 512 plus 320 per selected slide for revision, and 1,024 plus 384 per requested slide for generation (24,576 for automatic coverage). The transport checks the model limit before dispatch and uses the same allocation for the SDK and funded reservation. The shared projection reserves the model input ceiling. Narrow the selection or use the mock if the budget cannot cover it.
- Numeric checks compare generated values with cited evidence before accepting structured or uncertain content. Preserve signs, trailing zeros, percentages and units. The model must mark estimates and uncertain numbers with ≈. Review labels and relationships manually. A text check cannot prove a claim or detect every unit substitution.
- Invalid JSON, incomplete output, mismatched counts, unknown citations and duplicate replacement IDs stop the operation. A 15-minute, 32-entry in-memory cache reuses validated batches, including when retrying after a later failure. A failed save can be retried separately.
- Check `slides.gemini` in API logs for request number, model, attempt, status and reported token counts. Missing usage stays unknown. Free-tier HTTP 429 starts a one-minute cooldown. Check project quotas if it persists. HTTP 502, 503 or 504 can trigger one delayed retry. Check credentials and model access on client errors. These errors are separate from extraction warnings.

### Local drafting and sample tools

- The [slide API routes](../../apps/api/src/modules/slides/README.md) also support existing local workflows. **View sample deck** opens a demonstration with simulated revisions. **Local drafting** opens the previous lecture workflow.
- In **Deck contents**, **Add slide** opens blank fields for the chosen layout. Saving inserts the slide after the selected slide. Educators can duplicate a slide or move it within its section, then save the resulting order for PPTX export.
- **PDF-to-PPTX**: For local PDF drafting select **View sample deck**, then **Create a deck**. Load the source, select its pages, and enter a deck title. Optional **Topic focus** keywords prioritize matching pages and points when the draft is limited. The outline has up to four editable points per drafted page, with question numbers carried over and the source page cited in speaker notes. Partial extraction warnings stay visible while drafting. Save the reviewed deck before downloading the PPTX.
- PDF drafting removes repeated margin text and recurring numbered footers before selecting content. For recognizable lettered exams, it keeps each question’s subparts and marks together across consecutive selected pages and cites every contributing page. A gap in the selected pages starts a new group.
- The local PDF workflow joins nearby indented continuations to their original bullets. On comparison pages with consistently aligned native text, it keeps each selected row together in one editable point with both column labels and values.
- **Lecture Summary** in local drafting uses the same source library. The local drafting rules select text across the lecture, join adjacent wrapped PDF lines, and cite contributing locations in speaker notes. Review the editable outline before saving and exporting the deck.
- PDF lecture drafting uses line height and alignment to rejoin wrapped text, expands common display ligatures, and filters short labels next to unresolved diagrams and repeated fragments of quoted examples. The shared source evidence and extraction warnings remain available for review. The draft keeps citations for the text it uses and flags unreadable symbols.
- Lecture drafts keep aligned PDF rules and examples in the same point. When several points match the topic focus equally, the draft prioritizes the first formal rule within the four-point limit and presents selected points in source order.
- Lecture Summary ranks text locally using the topic focus, heading terms, and signals for definitions, explanations, and evidence. It can keep complete positioned PDF comparison rows together and select useful statements from recognizable code examples. Drafts cite the source segments they use.
- Choose **Try mock generation** on the default Slides page, or **Use backend mock** in local drafting. Select up to 32 saved native-text segments (up to 24,000 UTF-16 code units). The mock defaults to 3 slides and accepts 1–24. Edit an outline summary to use your wording in the deck. An unchanged or blank summary uses the source excerpt. Review the preview, then choose **Save deck**.
- In a mock deck, **Customize mock slides** supports a single slide, a section or a numbered range. The offline simulation alternates review and example prompts. Compare the changes and apply or discard them. Only the selection changes. Speaker notes and excerpts remain available. Save the result before downloading the PPTX. Mock generation and simulation use no live AI or AI expenditure. Document ingestion has separate settings.

- **Improve wording with AI** is optional for individual cited slides in **Review outline**. PaperForge drafts the outline and fills the selected slide layouts locally. When you click the button, one Gemini request sends that slide's draft summary and up to 1,600 characters of its cited native text. Gemini can join fragments and add a short explanation supported by the cited text. Review the revised summary before confirming the deck. Slide titles, order, layouts, theme, and citations come from PaperForge. Unreadable source material still needs better extraction.
- Funded Gemini mode requires `PAPERFORGE_SLIDES_GEMINI_LIVE_ENABLED=true`, `GEMINI_API_KEY`, `PAPERFORGE_AI_USD_TO_MYR`, and `PAPERFORGE_AI_AVAILABLE_BUDGET_MICROMYR`. Enable one Slides Gemini mode at a time. The SQLite ledger accounts for funded calls, and the Free Tier uses Google's project quota. Save the reviewed deck to export it.
- **Edit slide** switches between title and section divider or between title and content and two columns. Existing points and notes carry over, and **Swap columns** reverses the two columns.
- Selective regeneration requires cited segments. Newly added slides without citations can be edited locally.

### Offline acceptance for report sections 1.4.4 and 1.7.1

| Responsibility                   | Acceptance check                                                                                                                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source-to-slide generation       | Upload synthetic PDF, DOCX and PPTX materials through ingestion. Confirm source order, citations, mock labeling and extraction warnings. Verify structured precision and uncertain values separately with an injected generator. |
| Structure and content management | Edit the outline title and summary, preview the result, change speaker notes, save and reopen.                                                                                                                                   |
| Selected-section regeneration    | Preview a single slide, a numbered range and a section. Verify that discard and invalid responses leave the saved deck unchanged.                                                                                                |
| Preservation                     | Compare unaffected slides including identity, order, formatted text and notes. Verify educator notes on selected slides after applying revisions.                                                                                |
| PowerPoint export                | Download the saved presentation and inspect editable text and notes, joining text runs across line wraps.                                                                                                                        |

Use the Slides Vitest suites for the regression checks. The deterministic mock demonstrates selection and editing. Injected provider responses exercise validation, task limits and funded accounting. Real generation quality, provider availability, billing and the shared authorization configuration require separate live review.

### Removing an uploaded document

`DELETE /api/v1/sources/:sourceId` accepts the full document UUID of a PDF, DOCX or PPTX uploaded by the signed-in educator. It removes the workspace copy, extracted text and retained visuals. The original file on the educator's computer stays intact.

In the Source library on Ingestion or Slides, choose **Delete** beside the PDF, check the filename and short ID, then choose **Delete permanently**.

PaperForge pauses deletion during ingestion and slide generation, revision or saving. A saved presentation, quiz, examination, exam blueprint or usage record that refers to the document prevents deletion. SQLite commits the change before private files are removed, so a failed transaction leaves the files intact. A cleanup warning means a maintainer should check for unlinked private files. Unsaved work in other tabs is outside the saved-work check.

Saving a deck checks its deck, section and slide citations in the same SQLite transaction as the save. If a cited document or segment is missing, PaperForge keeps your edits in the current view and asks you to regenerate the draft using sources from the Source library. Older saved decks with missing citations remain available to open and export.

This action assumes a single operator with one local PaperForge server per workspace. The server requires the configured loopback host, matching browser origin and ingestion intent. These checks cannot distinguish people sharing a running workspace or isolate other local processes. Before multi-user deployment, require authenticated document-level management permissions, track operations across workers and extend reference checks to any new stores for saved work.
