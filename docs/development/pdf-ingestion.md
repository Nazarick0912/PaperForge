# Native PDF ingestion

Run `pnpm dev` and open `http://127.0.0.1:5173/ingestion`. For compiled integrated serving, run `pnpm build` then `pnpm start` and open `http://127.0.0.1:3000/ingestion`. Select a PDF and choose **Upload and extract**. The page shows job status, native text grouped by available page, warnings, unresolved visuals, and the persisted source ID. Save that ID to retrieve the same snapshot after a restart.

## HTTP contract

| Endpoint                               | Request                                     | Response                                                                                 |
| -------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `POST /api/v1/sources/upload`          | Multipart with exactly one PDF under `file` | `202` with `{ jobId, status }` and the job URL in `Location`                             |
| `GET /api/v1/ingestion-jobs/:jobId`    | UUID v4 job ID                              | Current job state, with `sourceId` only after completion                                 |
| `DELETE /api/v1/ingestion-jobs/:jobId` | UUID v4 job ID                              | Requests cancellation and returns current state. Repeat requests return the actual state |
| `GET /api/v1/sources/:sourceId`        | UUID v4 source ID                           | `{ source }` with the validated immutable snapshot                                       |

Uploads and cancellations require `X-PaperForge-Intent: ingestion`. A browser Origin must exactly match the permitted loopback Host and port for the integrated server or Vite development proxy. Deliberate loopback CLI requests may omit Origin when they include the intent header. The server uses the existing error envelope for invalid requests (`400`), rejected intent (`403`), unknown or expired records (`404`), busy admission (`409`), receipt deadline (`408`), size (`413`), unsupported media (`415`), and unavailable supervision (`503`).

The upload accepts one nonempty `.pdf` file with a PDF signature and an optional part media type of `application/pdf` or `application/octet-stream`. The file limit is 25 MiB and the entire request limit is 26 MiB. The single-part multipart profile bounds the header block to 8 KiB and the UTF-8 display filename to 255 bytes.

## Jobs and shutdown

The browser retries temporary job-status failures for up to 310 seconds from the start of monitoring. If updates stop, **Retry status** starts a new monitoring window for the same job. A saved source ID remains visible if retrieval fails. Use **Retry source retrieval** to fetch that snapshot again.

Only one upload or extraction may be admitted per API process. The five-minute ingestion deadline starts before body receipt. The native extractor also enforces its own 60-second deadline. Jobs progress through `queued`, `extracting` and `finalizing`. Cancellation enters `cancelling` until the operation settles. Terminal jobs are `completed`, `failed` or `cancelled`. A valid `ready`, `partial` or `unusable` snapshot completes the job. The last 32 terminal jobs are retained for up to 15 minutes in memory.

An interrupted upload releases its receipt reservation. An accepted job continues if its HTTP response disconnects or the browser stops polling. Cancellation before commit can stop the job. If a source has committed, the job reports completion. Filesystem and SQLite finalization are synchronous, and the total deadline is checked before entering persistence and again before the database save. An in-progress synchronous commit runs to its outcome.

Shutdown stops admission, aborts pending receipt or extraction, and waits for job finalization before closing SQLite. The API retains its ten-second graceful shutdown backstop. The development supervisor can end its child sooner. The native watchdog owns extraction cleanup when the API parent exits abruptly. If native cleanup is unconfirmed, admission stays closed until the supervisor has sufficient evidence. Follow the [cleanup recovery procedure](./setup.md#native-pdf-extraction-cleanup-could-not-be-confirmed) before restarting when ownership cannot be established.

## Persistence and recovery

The exact uploaded bytes are retained in the configured private `.data` subtree under a fresh UUID. SQLite schema v1 associates that private key with the immutable `SourceDocument`. Reimports receive new document and segment IDs. Job IDs expire and do not survive a restart. The retrieval endpoint returns the canonical source only.

If a save throws, the repository checks the expected snapshot and association while holding a SQLite write lock. It recognizes an exact committed result and deletes a newly created original only if the file still belongs to that import and the key has no source reference. Source saves check the original's existence under the same lock. Uncertain outcomes retain the original. An abrupt exit between file creation and commit can leave an orphan. For manual reconciliation, stop all writers using the data root, back up the private data, verify the SQLite database is healthy, and check `source_documents.original_file_key` against the specific file. Preserve the file if any reference or ownership is uncertain.

## PF-04.3-C verification

After `pnpm check` and `pnpm verify:pdf-worker`, run `node apps/api/scripts/verify-ingestion.mjs` from the repository root. The script starts the compiled integrated app with a temporary private data directory and uploads synthetic text, mixed-content, and image-only PDFs. It verifies exact original bytes, snapshot associations, fresh IDs on reimport, retrieval after a normal restart, and `SourceContext` resolution. Use `/ingestion` to verify browser selection, stage feedback, cancellation and retrieval. Check the candidate commit on both Windows and Ubuntu CI.

PF-04.3 produces native text and unresolved visual records. Image-only PDFs can complete as `unusable`. PF-04.4 will add visual recovery and physical asset persistence through the document service and its private asset transfer boundary. PF-04.6 will expand the educator workflow.
