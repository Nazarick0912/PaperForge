# Module 4 — Modular Slide Deck Generator

- **Module**: Module 4 (`slides`)
- Module 4 handles source-grounded lecture slide outlining, generation, and editing.
- `PUT /api/v1/slides/:deckId` saves a complete `SlideDeck` and returns it. `GET /api/v1/slides/:deckId` returns the saved `SlideDeck`. Successful responses use the existing `SlideDeckSchema`. Errors use `ApiErrorResponse`.
- Both routes use the shared SQLite slide-deck repository. Updating an existing deck ID replaces its saved snapshot. The browser opens saved decks at `/slides/<deckId>`. A new deck can contain up to 100 slides. An older, longer deck can be edited and saved without increasing its length.
- `GET /api/v1/slides/:deckId/export.pptx` downloads the saved deck as an editable 16:9 PowerPoint file. It generates the file in memory with PptxGenJS from the same SQLite snapshot and supports every slide layout and theme, with placeholders, native lists, slide numbers, an optional footer and speaker notes. Save changes before exporting. `pptx-export.ts` draws the shared layout. `pptx-package.ts` then completes what PptxGenJS 4.0.1 cannot write, such as placeholder styles, footer links and theme colours.
- **Specification**: See [Module 4 Specification](../../../../../docs/modules/04-slide-generator.md).
- Routes and services consume approved contracts from `@paperforge/shared` and reuse centrally coordinated infrastructure.

## Generation

- Every generated two-column slide has a heading above each column. An answer without one is rejected.
- Prompts say that slides hold text only. Speaker notes may mention a figure only by naming its page or slide number in the source.
- `GET /api/v1/slides/generation/options` reports the server mode. The browser must confirm the same mode and consent to send extracted text. Live requests require the loopback origin.
- With `AI_PROVIDER=openai-compatible`, omit `targetSlideCount` on `POST /api/v1/slides/generate-outline` for Automatic, or request 1–100 slides. Send `maxSlideCount` instead to set a limit from 1 to 100. The API rejects a request with both. Long outlines start with a section plan. The [passage packer](../../../../../docs/architecture/decisions/0012-source-understanding.md#retrieval-for-generation) samples each group of sections separately. The API allows ten minutes for the outline and up to two corrections per planning call. Other providers use the deterministic mock for this workflow.
- After review, send `{ outline, theme, sourceReferences, otherSlides? }` to `POST /api/v1/slides/generate-deck` for up to 12 slides at a time. `otherSlides` lists titles outside this batch. Each batch has its own deadline and one correction attempt. Both routes require the loopback origin. Each request resolves the signed-in educator's selection and checks citations against it.
- `POST /api/v1/slides/generate-deck` also accepts a generation configuration with partial-extraction acknowledgement or a selection of cited slides and revision instructions. Live generation returns a validated deck or only validated replacements.
- A revision of one slide can add `refine` (the selected `text` or `visual`, and an action) and `theme`. Without `refine`, a revision only changes wording. A conversion that fails its source or layout checks returns `422` with the reason. `refine-request.ts` decides what was asked for and lists the words for each kind of visual. When a request offers options, such as "a comparison or process diagram", the first kind Refine can make wins, and the model chooses between different structures or chart types of that kind.
- Refine reads comma-separated options as one list. A phrase such as "A comparison or process diagram, please" can follow another instruction. A request that rules out an option, such as "Don't use charts or diagrams", does not trigger that conversion.
- The browser saves the initial generated deck through the existing PUT route. Revisions remain editable until explicitly saved. See the [module guide](../../../../../docs/modules/04-slide-generator.md#11-current-implementation-status) for configuration and limits.
