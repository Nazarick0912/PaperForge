# Shared source library

The ingestion page opens saved PDF, DOCX, and PPTX snapshots from the same library. Opening a saved source uses its persisted evidence and existing accounting summary. Previews fetch the source-owned verified images on demand. An embedded original and its derived processing image appear together for the same Office occurrence.

## Educator workspace

`/sources` shows document length and reading status from the derived source summaries. Uncertain reading order appears in the reading notes. On its own it leaves the source Ready. Other reading gaps still show the affected locations in the details. **What this covers** and the notes appear first. Choose **Show extracted content** to inspect text and images one page, slide or section at a time. A citation opens the drawer at the cited page. When the browser window regains focus, an open structural overview refreshes so it can pick up a completed AI overview.

Upload reads figures and scans by default when the configured service supports visual reading. The dialog discloses that images and text can go to the AI service and offers text-only reading. Text-only uploads send nothing to the AI service. The queue uses the same readiness labels as the library.

The upload queue belongs to the current browser tab. **Continue in background**, Escape and the close button keep the queue running across workspace pages. More files join the end of the queue using the current course and reading options. Each saved document refreshes the library. A background upload from a studio adds eligible sources to the draft where it started, including when you return to that draft after the upload finishes. In Quiz Studio, uploads wait to join while quiz creation or the saved-quiz prompt is open. In Slide Studio, uploads wait until deck settings are open and no request is running. If the draft is gone, open the result to create a new exam, quiz or slide deck from the sources. The status bar reopens the queue for review, cancellation or retry.

Each browser upload sends the initiating account ID in `X-PaperForge-Upload-Owner`. The server checks it against the current session before accepting the body and returns HTTP 412 on a mismatch. Older clients and offline verifiers that omit it still use the authenticated session. A stopped queue shows counts only. Files stay in memory only while waiting, processing or available for retry.

The queue looks up the selected course by ID before each upload, so a rename follows the same course and a deletion leaves the remaining documents unassigned. The server also clears a missing course code at import. Creating an exam, quiz or slide deck from an upload starts a separate history entry with just the chosen sources. Back restores the earlier draft.

A file can be removed until its upload starts. The queue checks this again after the account and course checks, just before it sends the file.

Progress checks retry a network failure, a 502 or a 503 up to eight times over about 24 seconds. **Cancel uploads** ends the wait and sends one cancel request. The server keeps jobs in memory, so a restart loses them and the next progress check returns 404. Nothing available to the browser links a lost job to a saved source, so the queue does not attach one. It clears the job, refreshes the library and asks the user to check there before uploading the file again.

**Cancel uploads** asks the server to cancel the active job and leaves waiting files unsent. Signing out or changing account stops the queue. An accepted job may still finish in the original library. Leaving or reloading the tab during a run prompts a warning. The queue cannot resume after a reload.

Structural overviews show section titles and locations. An AI overview adds summaries, topics and key concepts. Unusable sources include a next step. The library remembers text-only uploads for the active workspace session because list responses omit the reading mode.

Assign one source from its Course cell, or open **Assign to a course** to choose several unassigned documents. **Create a course** opens a dialog with the unassigned documents selected. Opening it from a row selects only that document. The browser remembers dismissal separately for each signed-in account.

The dialog sends one `PATCH /api/v1/sources` with `ids` and a `courseCode` string or `null`. Both source PATCH routes require `X-PaperForge-Intent: ingestion` and limit JSON to 16 KiB. A batch accepts 1 to 400 distinct UUIDs. The server updates owned rows in one transaction and returns their metadata in `sources`. Missing and other users’ IDs are omitted. The dialog offers to retry only the remaining documents and keeps any course it already created.

## Listing contract

`GET /api/v1/sources` returns up to 50 summaries in newest insertion order. Pass the returned `nextCursor` as `?cursor=<id>` to continue. The list includes the source ID, display filename where available, format, extraction status, and segment, warning, retained asset, and unresolved visual counts. It omits the import timestamp and extraction mode because the persisted source snapshot does not reliably record them. The existing detail and asset endpoints supply inspection data under the same local-only protection.

The optional `generationEligible` flag helps the Desk and teaching material pickers exclude sources with no selectable native text. SQLite estimates the 24,000-character limit in Unicode code points. Generation enforces the exact limit in UTF-16 code units. Past papers with extracted segments can still provide exam structure, including scanned and table-only papers. The segment count still includes all extracted content.

The shared HTTP surface adds `SourceListSchema` and `SOURCE_LIST_PAGE_SIZE`, increasing the exact runtime export count from 171 to 173. SQLite stays at schema version 5.

## Consuming a selection

Modules can reuse `SourceLibrary` and `SourceInspection` from the web app's `components/sources` directory. Use the optional `selection` prop on `SourceInspection` or render `SourceSelection` directly. The component accepts controlled references and an optional `allowsReference(reference, source, purpose)` function for module-specific eligibility. Keep separate selection state for exam structure and instructional content. The picker emits existing `SourceReference` values such as `{ documentId }` or `{ documentId, segmentId }`.

Validate a submitted reference list with `SourceReferenceListSchema` at the backend workflow boundary. Load the referenced snapshots from the existing source repository, apply purpose-specific requirements, and call `resolveSourceContext(references, documents)`. Use that result for the consuming workflow. The canonical context preserves selected segment identities and excludes auxiliary content, unresolved visuals, and optional interpretation. Development-mock observations are ineligible for canonical recovered evidence. Partial extraction remains visible in the picker and resolved source metadata.

Module 1 uses structural references for exam blueprints and instructional references for generation. Modules 2 and 4 use instructional references for quizzes and slides. Phase 05 can proceed with these canonical contracts and a deterministic mock-first generation provider.

For numerical chart tasks, read the selected structured observations and preserve their `precision` and estimation basis. Use approximate observations for comparisons and trends. Standalone AI text echoes from the same visual carry no verified category, series, or precision and must never upgrade an approximate observation into an exact value. Select the structured chart segment when its observations are needed.
