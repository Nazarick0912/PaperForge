# Module 3 — Unified Assessment Editor & Export Engine

A producer can persist an `Assessment` through `repositories.assessments.create()` or `repositories.assessments.createGeneratedExam()`. Module 1's examination workspace and Module 2's quiz generator hand off directly to `/editor/<assessment UUID>`, and educators can also browse saved exam and quiz drafts at `/editor`. In development, **Load Sample Exam & Quiz** creates a new pair of synthetic drafts on each click.

Opening a draft from the picker loads a new document so the browser can warn about unsaved changes on Back. The browser controls when it shows the warning and typically requires interaction with the page first.

## Local API

Use the configured loopback host under `/api/v1/assessments`. The browser client sends same-origin requests. POST, PUT, and DELETE require `X-PaperForge-Intent: assessment-editor`. Browser origins must match the host, and POST and PUT require `Content-Type: application/json`.

- `GET /` lists summaries in UUID order. Exam counts include top-level items and total marks reflect required questions. Course and timestamps can be null.
- `GET /:id`, `PUT /:id` and `DELETE /:id` read, upsert and delete drafts. PUT accepts a full canonical assessment with matching ID and immutable kind. Edits may intentionally diverge from a generation blueprint, but provenance-linked examinations must preserve their confirmed `blueprintId` association and instructional `sourceReferences` (HTTP 409 on removal or modification) and cannot be deleted through `DELETE /:id` (HTTP 409).
- GET and PUT return `X-PaperForge-Revision` with the document. Send that UTC timestamp with millisecond precision as `X-PaperForge-Expected-Revision` on PUT or DELETE to protect against concurrent edits. A malformed value returns 400. A mismatch or conditional PUT of a missing assessment returns 409 with `REVISION_CONFLICT`. A missing DELETE target returns 404. Omitting the header keeps writes unconditional.
- `POST /dev/seed` accepts `{}` in development and tests.
- `POST /:id/preview` accepts `{assessment, view, courseCode}` for unsaved edits. `courseCode` is optional. A sandboxed iframe displays the print template as a continuous A4-width sheet, with a separate cover sheet and simulated running header when enabled. Only the exported PDF has final pagination.
- `POST /:id/export/pdf` accepts `{view}` with `questionPaper` or `markingScheme`. PDF and Moodle XML downloads read the saved assessment, and PDFs print its saved course code.
- `GET /:id/export/moodle-xml/preflight` reports quiz export warnings. Fix blocking issues and review any remaining warnings before sending `POST /:id/export/moodle-xml` with `{"acceptWarnings":true}`.

KaTeX `0.19.1` renders portable inline and display math. Both syntax errors and commands that require KaTeX trust, such as `\href`, are flagged as invalid LaTeX. A schema-valid draft can still be saved when LaTeX needs correction. The workspace links to affected fields and the preview lists affected locations. Both export endpoints return HTTP 400 with `VALIDATION_ERROR` when the saved draft contains invalid LaTeX, including in fields hidden in the requested PDF view.

Both views use the assessment’s optional `presentationProfile` and the shared default when omitted. It controls the masthead, bilingual labels, numbering, marks, write-in space and running page details. A cover count or continuation marker triggers a second print in the same browser session. The renderer compares the count against the actual PDF bytes and fails after three passes if pagination keeps changing.

## PDF verification

Install Chrome, Chromium, or Edge, or set `PDF_BROWSER_PATH` to an absolute executable path in the API environment. Windows discovery checks standard Chrome and Edge installation paths. Linux checks Chrome and Edge paths before Chromium paths. `playwright-core` `1.66.1` drives the installed browser with embedded fonts and a disposable profile inside private storage.

Run `pnpm verify:editor-pdf` after a build. The verifier uses an in-memory database and `pdfjs-dist` `6.5.438` to check eight real PDFs for A4 dimensions, page counts, running headers and footers, mark alignment, text bounds and view-specific content. It checks the printed masthead and answer lines, a 90-term inline expression, invalid math rejection and preview diagnostics. A separate 100-question quiz exercises three-digit numbering and an oversized prompt with 12 answer lines. Four more PDFs check the default course code, numbering across sections, and inline code that stays on one line. The Windows and Ubuntu hosted CI matrix invokes the same verifier after `pnpm check`. API unit tests use an injected renderer and require no browser.

The browser has 45 seconds to start, allowing for cold Chrome launches on Windows. If a render fails, the verifier prints the error name and a sanitized first line of the message to stderr.

## Moodle XML

| Quiz question        | Moodle question | Mapping                                                                 |
| -------------------- | --------------- | ----------------------------------------------------------------------- |
| Multiple choice      | `multichoice`   | One correct choice. Option order stays fixed.                           |
| True or false        | `truefalse`     | The correct choice receives full credit.                                |
| Fill in the blank    | `cloze`         | Whole marks, simple literal answers, and context free of braces.        |
| Other fill-in blanks | `shortanswer`   | Visible blank and a preflight warning. Preserves fractional marks.      |
| Exact short answer   | `shortanswer`   | Case policy is exported. Literal asterisks are escaped.                 |
| Model answer         | `essay`         | Manual grading. Model answer and guidance go to the grader information. |

The exporter writes marks, explanations as general feedback, and LaTeX delimiters for Moodle's math filter. Source references, cognitive levels, and difficulty stay in PaperForge. Preflight blocks XML 1.0-invalid characters, literal backslashes or line breaks in accepted answers, and matching policies with trimming disabled. Preflight warns about Moodle's Unicode normalization and whitespace handling for both exact short answers and Cloze blanks. It also warns when Moodle applies case folding.

In the live Moodle 5.1.5 run, a case-sensitive short answer for `é` accepted a decomposed `e` followed by a combining acute accent. Moodle rejected `é` surrounded by nonbreaking spaces. PaperForge's matching policy keeps the two Unicode forms distinct and uses JavaScript `trim()`, which removes surrounding nonbreaking spaces.

The serializer validates its output with `@xmldom/xmldom` `0.9.12`. A live Moodle 5.1.5 import and grading run (Build 20260608, PHP 8.4.29, PostgreSQL 17.12) imported ten synthetic questions. The baseline passed 70 of 75 assertions. The CDATA whitespace correction passed 75 of 75, including HTML spacing, literal answer matching, and an essay grade saved and reloaded. The run checked stored math markup. MathJax display remains unverified.

DOCX remains deferred.
