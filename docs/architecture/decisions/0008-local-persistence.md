# ADR-0008: Local SQLite and Private File Storage

## Status

The Phase 03 implementation is undergoing acceptance in [PR #3](https://github.com/Nazarick0912/PaperForge/pull/3). This ADR records the tooling selection (`DEC-001`) and the layout that implements `OBS-001`.

## Decision

- The backend uses Node 24's built-in `node:sqlite` with prepared SQL and no ORM or query builder. The small set of operations loads and saves whole documents by ID.
- The API opens one connection at startup, applies numbered migrations in a transaction, and closes the connection after HTTP shutdown. Migration version checks run under a SQLite write lock. Startup rejects a schema version newer than the application.
- Exam and quiz drafts share an assessment repository. Exam blueprints, slide decks, and source snapshots have their own repositories. Each repository saves and reads by ID and validates with the existing shared schema. Saving an existing assessment, blueprint, or deck ID updates that document. An existing assessment ID keeps its kind.
- `DATA_DIR` defaults to repository-root `.data`. An override may select a subdirectory such as `.data/sandbox`. Inside that directory, the database and SQLite sidecars are adjacent, originals go under `sources/`, and disk-backed export artifacts go under `artifacts/`. Stored file keys are generated UUIDs. Physical path checks reject symlinks, junctions, and additional hard links on managed files.
- A `SourceDocument` is an immutable extraction snapshot. Saving an equivalent snapshot is idempotent. Equality compares the JSON values, ignoring object property order and UUID letter case while preserving array order and assigned values. Conflicting content under an existing ID is rejected before any update. Re-extraction creates fresh document and segment UUIDs so older references continue to resolve to their original content.
- SQLite stores the original's private file key and the filesystem holds its bytes. An equivalent save can attach an existing original to an unlinked snapshot. An attached key is retained on later saves, cannot be replaced, and is unique to its source record.
- Vite denies requests for files under `.data/` during development. The integrated server serves files from the compiled web directory.

## Persistence representation and scope

- Repositories store schema-validated JSON. Optional object properties with an explicit value of `undefined` are omitted by JSON serialization. Assigned values, IDs, references, and array order are retained. Reads validate the parsed JSON with the same schemas. Pure domain utilities still preserve own-property presence for in-memory objects.
- `ExamBlueprintCandidate` and `SlideOutline` have no repositories in Phase 03. They are intermediate review objects for future module workflows. Generation configurations and transient editor state also stay outside Phase 03 storage.
- For assessments and slide decks, `updated_at` is the current revision. Every content save, metadata patch and course-code cascade uses the later of the current UTC time and the stored value plus one millisecond. Rows without a timestamp use `1970-01-01T00:00:00.000Z` as the initial revision until edited. No migration or revision history is needed.
- The repository reads content and revision together. When the caller supplies an expected revision, the repository compares it with the owner's row under the same SQLite write lock as the save or delete. A conditional save cannot recreate a missing row. Unconditional writes remain available for creation and existing clients.

## Consequences

- Schema changes require a reviewed SQL migration. Repository tests cover round-trips, migration rollback, and rejected writes.
- SQLite calls run synchronously inside the backend. Keep transactions short, and keep document extraction and AI work outside them.
- Phase 04 connects upload, extraction, and source deletion to these primitives. Its workflow owns cleanup of unlinked originals after failed imports and disposal of an original when its source record is deleted. Under the current unique-key constraint, a new snapshot that retains its own original uses a separate file key. The local file store and SQLite commit independently.
- This design assumes the project owner controls the local data directory. It protects against redirected managed paths and accidental exposure through the static web root. Other processes running under the same OS account can access local files. Hosted storage and retention policies belong to deployment design.

## When to revisit database tooling

Consider a query builder or ORM when a feature needs repeated joins or composable filters, or when frequent schema changes make handwritten migrations expensive to maintain. Consider another driver when a deployment or runtime requirement exceeds what `node:sqlite` supports.

When a future change exposes one of these needs, show the project owner a representative query, migration, or driver constraint. For query and migration problems, evaluate a query builder on the current driver first. Compare the maintenance cost of the current SQL with the proposed change. Account for existing `.data/` databases, cross-platform builds, and CI. Get project approval before changing the driver or introducing a query builder or ORM.
