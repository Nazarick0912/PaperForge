# ADR-0012. Derived source understanding

## Status

Implemented, review pending.

## Context

A PDF line can be too short to explain a topic. A recovered line can repeat the same warning in its compatibility text. An extraction warning can mean either a missing diagram or uncertain reading order. Educators need to distinguish these cases before they choose material.

## Decision

The API derives [passages, sections, and readiness](../../contracts/source-document.md#13-source-library-responses) from each validated source. The saved source and its citation IDs stay immutable. A passage links its compact text to the contributing IDs. A section groups passages under a title. Only source evidence supports citations.

SQLite v16 stores the derived data alongside the source. Both import paths write it in the source transaction. Foreign keys cascade deletes, and triggers update an external-content FTS5 index on passage changes. Queries join the source row to enforce current ownership, including after a legacy claim.

At startup, the migration transaction rebuilds missing or outdated rows with the same TypeScript builder. A change to the projection requires a builder version bump. Rebuilding replaces any AI overview with a structural one and makes no network requests.

Builder version 8 keeps numeric choices inside questions even when a choice equals the page number. It flags unresolved question order and uncertain scan readings. It reads extraction warnings and counts lost table content, including merged continuation cells. The `handwriting` reason is a note when the API could separate handwriting from print and a gap when it could not. The rebuild applies both to saved sources without changing the saved copy. A Word source saved earlier can move to Needs check because its lost cells were recorded but never counted. Uploading it again reads nested tables and clears the gap if nothing is lost.

Builder version 9 treats uncertain reading order as a note. A source with only this warning is Ready. During startup the migration refreshes only the listing for valid version 8 sources, preserving AI overviews, passages and their search index because the passage projection is unchanged. Older versions, missing rows and invalid snapshots still follow the full rebuild path.

An older Word or PowerPoint table can have an unreadable cell that originally held only spaces. Those snapshots used one marker for both whitespace and unsupported content. The `legacyCells` note advises the lecturer to upload the file again. A fallback warning that explicitly reports an omission still counts as a gap.

An invalid snapshot or a mismatched ID leaves the original row untouched and contributes no search results. If the payload parses as JSON and has a valid database ID and recognizable format, the library can show an unusable entry. Unparseable payloads stay out of the list and startup continues. Startup retries these rows on the next rebuild. Database and index errors still roll back the transaction.

Upload authorization covers images for visual reading and bounded passage text for an AI overview. The overview can run after commit when both generation and visual reading use the OpenAI-compatible provider. A quota, billing, or credentials failure during visual reading leaves the structural overview in place. The job sends passage text as untrusted data. Local validation requires one result for each supplied section. The server supplies every citation ID and location. AI titles and concepts affect ranking and display only.

## Retrieval for generation

A document reference selects the whole document. Individual references restrict the scope to those IDs. The server rebuilds compact passages from the authorized snapshot, excluding unselected text even when it shares a passage. Search ignores common English and Malay function words. When any selection is partial, a temporary FTS5 index scores the selected text across all participating documents. Unselected lines, headings and overview keywords cannot contribute to these scores. Quiz topics, compatible exam guidance and slide topics focus the prompt on sources whose strongest selected BM25 hit reaches half the best strength. Equal scores or no hits leave the even split unchanged. Rewrites rank within the draft’s saved references unless the educator explicitly chooses whole sources. The packer serves the source with the least text so far and visits distinct sections before taking more from a section. It uses BM25 within each round and spreads ties from both ends toward the middle. Prompt order follows the documents.

`AI_EVIDENCE_CHARACTERS` defaults to 60,000 characters of passage text and accepts 1,500 to 200,000. Small model windows can use a smaller share per source. Outline slides can carry the document ID, passage ordinal and admitted length of each citation. Deck generation derives citations from the remaining slides and rebuilds their slices from authorized sources. It reserves text from the longest cited passage on each slide first, then shares the window across cited lines. Short lines release unused space. The slide, section and outline keep only references with admitted text. New slides without citations can use the other slides’ evidence. An entirely new plan uses the selected sources. Older outlines have only segment IDs, so the server replays the default sampling order and uses one chunk per ambiguous citation. The Gemini exam pilot reserves room for instructions and escaped JSON and still enforces its 32 KiB serialized request limit, eight leaves, authorization fingerprint, single dispatch and ledger. Structural blueprint extraction reads the paper separately.

## Consequences

Listing reads cached summaries without parsing each source. FTS5 ranks matches across the selected, owned sources using BM25. Whole-document queries use term statistics from the local index. Partial selections use statistics from the temporary index, which the repository drops after the query. The extra storage and rebuild cost grow with the amount of source text.

The optional overview queue runs one request at a time, holds up to eight waiting jobs, and cancels on shutdown. Each attempt checks that the source still exists under the uploader's account and has at most two minutes within a four-minute job deadline. Throttling, server errors and timeouts allow up to two retries. The queue honors `Retry-After` or waits one then two seconds. A quota or billing rejection ends the job immediately.

The model receives up to 32,000 characters across at most 64 evenly spaced sections. Other sections keep their structural titles and concepts. Excess jobs and failed requests keep their structural overview.
