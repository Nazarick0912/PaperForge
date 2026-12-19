# Module 3 — Unified Assessment Editor & Export Engine

Modules 1 and 2 can persist an `Assessment` through `repositories.assessments.create()` and link to `/editor/<assessment UUID>`. The editor also lists drafts at `/editor`. In development, **Load Sample Exam & Quiz** creates a new pair of synthetic drafts on each click. Delete unwanted samples in the picker.

## Local API

Use same-origin requests with JSON bodies under `/api/v1/assessments`. The browser client lives in `apps/web/src/lib/api/assessments.ts`.

- `GET /` lists summaries in UUID order. Exam counts include top-level items and total marks reflect required questions. Course, subject and timestamps are null because the domain and storage contracts omit them.
- `GET /:id`, `PUT /:id` and `DELETE /:id` read, upsert and delete drafts. PUT accepts a full canonical assessment with matching ID and immutable kind. Edits may intentionally diverge from a generation blueprint. Concurrent edits use last-write-wins.
- `POST /dev/seed` accepts `{}` in development and tests.
- `POST /:id/preview` accepts `{assessment, view}` for unsaved edits. A sandboxed iframe displays the print template in horizontal A4 columns. Browser layout can differ slightly from Chromium print pagination.
- `POST /:id/export/pdf` accepts `{view}` with `questionPaper` or `markingScheme`. Both exports read the saved revision.
- `GET /:id/export/moodle-xml/preflight` reports quiz export warnings. After review, `POST /:id/export/moodle-xml` with `{"acceptWarnings":true}`. Blocking issues must be resolved in the editor. Model answers use manually graded essays. Fractional or syntax-sensitive blanks use a disclosed short-answer fallback. Verify MathJax and matching behavior in the target Moodle instance.

## PDF verification

Install Chrome, Chromium or Edge, or set `PDF_BROWSER_PATH` to an absolute executable path in the API environment. The renderer uses embedded fonts and a disposable profile inside private storage. After `pnpm build:api`, run `node apps/api/scripts/verify-editor-pdf.mjs` from the repository root to check all four PDF downloads against an in-memory database. Unit tests inject a renderer and need no browser.

DOCX remains deferred.
