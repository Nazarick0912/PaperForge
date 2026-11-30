# ADR-0008: Local SQLite and Private File Storage

## Status

Accepted for Phase 03 (`DEC-001`). The file layout implements `OBS-001`.

## Decision

- The backend uses Node 24's built-in `node:sqlite` with prepared SQL and no ORM or query builder. The small set of operations loads and saves whole documents by ID.
- The API opens one connection at startup, applies numbered migrations in a transaction, and closes the connection after HTTP shutdown. Migration version checks run under a SQLite write lock. Startup rejects a schema version newer than the application.
- Exam and quiz drafts share an assessment repository. Exam blueprints, slide decks, and source documents have their own repositories. Each stores the complete canonical document as JSON and validates it with the existing shared schema on write and read. Assessment kinds remain stable for an existing ID.
- `DATA_DIR` defaults to repository-root `.data`. An override may select a subdirectory such as `.data/sandbox`. Inside that directory, the database and SQLite sidecars are adjacent, originals go under `sources/`, and disk-backed export artifacts go under `artifacts/`. Stored file keys are generated UUIDs. Physical path checks reject symlinks, junctions, and additional hard links on managed files.
- Keep an uploaded original while its source record exists so an educator can re-extract it. SQLite stores the relative file key, and the filesystem stores the bytes. An update to extracted text or metadata preserves the original link.
- Vite denies requests for files under `.data/` during development. The integrated server serves files from the compiled web directory.

## Consequences

- Schema changes require a reviewed SQL migration. Repository tests cover round-trips, migration rollback, and rejected writes.
- SQLite calls run synchronously inside the backend. Keep transactions short, and keep document extraction and AI work outside them.
- Phase 04 connects upload, extraction, and source deletion to these primitives. Its workflow owns cleanup of unlinked originals after failed imports and disposal of an original when its source record is deleted. The local file store and SQLite commit independently.
- This design assumes the project owner controls the local data directory. It protects against redirected managed paths and accidental exposure through the static web root. Other processes running under the same OS account can access local files. Hosted storage and retention policies belong to deployment design.
