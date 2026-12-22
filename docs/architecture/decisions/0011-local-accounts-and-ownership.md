# ADR-0011: Local accounts and ownership

## Status

Implemented, review pending.

## Context

PaperForge stores educational materials in a local SQLite database and keeps original uploads and visual assets in private file storage. The application needs to support several educators on the same installation. Authentication establishes who is making a request, and ownership controls which records that person can access.

## Decision

PaperForge stores local educator and administrator accounts in SQLite. It hashes passwords with scrypt and a random salt per password. Sign-in issues an opaque random session token in an HttpOnly, SameSite=Lax cookie. SQLite stores only the SHA-256 digest of the token. Sessions expire after seven days, and signing out revokes the session.

Protected API routes require a valid session. Authentication middleware uses `AsyncLocalStorage` to carry the signed-in user's ID through the request. SQLite repositories use that ID to scope reads and writes for courses, sources, exams, quizzes, and slide decks. Blueprint confirmations and exam provenance inherit ownership from their parent records. A foreign record is treated as missing, and a save cannot take over an existing ID. Administrators can manage accounts and view diagnostics through admin endpoints. They access content under the same ownership rules as educators.

New records created through the API receive the current user's ID. Ownership is write-once, and database triggers prevent changing an assigned owner. Startup assigns legacy unowned records to the configured administrator or to an existing active administrator when no email is configured.

## Consequences

A fresh production database requires administrator credentials at startup. Development supplies local defaults. See the [accounts setup guide](../../development/setup.md#accounts).

Account deletion removes the user's content and sessions and initiates cleanup of associated private files. AI usage ledger entries remain for accounting, with links to deleted sources cleared. File and reference integrity checks continue to examine all records. Startup, migrations, and trusted operator tools can perform system-wide work outside a request's ownership context.
