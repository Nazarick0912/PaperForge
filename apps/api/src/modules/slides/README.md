# Module 4 — Modular Slide Deck Generator

- **Module**: Module 4 (`slides`)
- Module 4 handles source-grounded lecture slide outlining, generation, and editing.
- `PUT /api/v1/slides/:deckId` saves a complete `SlideDeck` and returns it. `GET /api/v1/slides/:deckId` returns the saved `SlideDeck`. Successful responses use the existing `SlideDeckSchema`. Errors use `ApiErrorResponse`.
- Both routes use the shared SQLite slide-deck repository. Updating an existing deck ID replaces its saved snapshot. The browser opens saved decks at `/slides?deck=<deckId>`.
- `GET /api/v1/slides/:deckId/export.pptx` downloads the saved deck as an editable 16:9 PowerPoint file. It generates the file in memory with PptxGenJS from the same SQLite snapshot and supports all four slide layouts and themes, with native text, lists, and speaker notes. Save changes before exporting. The preview's temporary text size is independent of export.
- **Specification**: See [Module 4 Specification](../../../../../docs/modules/04-slide-generator.md).
- Routes and services consume approved contracts from `@paperforge/shared` and reuse centrally coordinated infrastructure.
