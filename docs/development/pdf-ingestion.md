# PDF Ingestion (Native-First and Hybrid)

PaperForge supports native-only PDF extraction (the default) and optional explicitly authorized hybrid PDF extraction (`PF-04.4-B3`) that pairs supervised native PDF text extraction and verified PNG visual asset rendering (`PF-04.4-B1`) with the backend-private Gemini visual extraction service (`PF-04.4-B2`).

Run `pnpm dev` and open `http://127.0.0.1:5173/ingestion`. For compiled integrated serving, run `pnpm build` then `pnpm start` and open `http://127.0.0.1:3000/ingestion`. Native-only extraction runs locally with zero external API keys or requests. Hybrid extraction requires both explicit server configuration and explicit per-upload educator authorization.

## Configuration

| Environment variable                          | Default       | Notes                                                                                                                            |
| --------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `PAPERFORGE_VISION_MODE`                      | `native-only` | `"native-only"`, `"mock"` (dev/test only; never exposed as canonical AI evidence), or `"live"`.                                  |
| `PAPERFORGE_GEMINI_LIVE_ENABLED`              | `false`       | Must be `"true"` alongside `PAPERFORGE_VISION_MODE="live"` to enable live Gemini visual extraction.                              |
| `GEMINI_API_KEY`                              | unset         | Server-side credential required only in live mode; key presence alone never enables live inference. Never entered in browser UI. |
| `PAPERFORGE_VISION_USD_TO_MYR`                | unset         | Operator-configured MYR/USD accounting conversion rate (`0.01..1000`) required in live mode.                                     |
| `PAPERFORGE_VISION_AVAILABLE_BUDGET_MICROMYR` | unset         | Operator-configured monthly cap in integer micro-MYR (`1..30000000`, RM30 max application ceiling) required in live mode.        |

Ambient SDK variables cannot silently redirect Gemini requests or substitute credentials; production always pins `https://generativelanguage.googleapis.com` (`v1beta`), `gemini-4-hydrogen`, `MEDIA_RESOLUTION_HIGH`, `ThinkingLevel.LOW`, `temperature: 0`, `maxOutputTokens: 2048`, and `retryOptions: { attempts: 1 }`.

## HTTP contract

| Endpoint                                        | Request                                                                                                                                                       | Response                                                                                                                                                                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/sources/ingestion-capabilities`    | Loopback `Host`                                                                                                                                               | `{ defaultMode: "native-only", hybridAvailable, unavailableReason? }` (zero secrets, keys, or storage paths)                                                                                                               |
| `POST /api/v1/sources/upload`                   | Multipart single PDF under `file`; optional `X-PaperForge-Extraction-Mode` (`native-only` \| `hybrid`) and `X-PaperForge-External-Visual-Consent: authorized` | `202` with `{ jobId, status, mode? }` and `Location` header; `403` if hybrid consent missing; `503` if server hybrid unavailable                                                                                           |
| `GET /api/v1/ingestion-jobs/:jobId`             | UUID v4 job ID                                                                                                                                                | Current state (`queued`, `extracting`, `rendering-visuals`, `extracting-visuals`, `finalizing`, `cancelling`, `completed`, `failed`, `cancelled`), optional `mode`, bounded `visualProgress`, and safe `accountingSummary` |
| `DELETE /api/v1/ingestion-jobs/:jobId`          | UUID v4 job ID with `X-PaperForge-Intent: ingestion`                                                                                                          | Requests cancellation and returns current state. Repeat requests return the actual state.                                                                                                                                  |
| `GET /api/v1/sources/:sourceId`                 | UUID v4 source ID                                                                                                                                             | `{ source, accountingSummary? }` (`accountingSummary` included when vision attempts exist in the ledger)                                                                                                                   |
| `GET /api/v1/sources/:sourceId/assets/:assetId` | UUID v4 source ID and asset ID                                                                                                                                | Verified source-scoped `image/png` bytes with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`                                                                                                              |

Uploads and cancellations require `X-PaperForge-Intent: ingestion`. Browser `Origin` must exactly match the permitted loopback `Host` and port for the integrated server or Vite development proxy. Deliberate loopback CLI requests may omit `Origin` when they include the intent header. Existing native-only clients omitting `X-PaperForge-Extraction-Mode` continue receiving unchanged native-only behavior and response shapes.

The upload accepts one nonempty `.pdf` file with a `%PDF-` signature and an optional part media type of `application/pdf` or `application/octet-stream`. Limits: 25 MiB file, 26 MiB multipart request, 8 KiB part headers, 255-byte UTF-8 filename, 100 PDF pages.

## Hybrid orchestration, normalization, and partial recovery

When authorized hybrid mode runs:

1. Supervised native extraction (`extracting`) parses authoritative PDF text and detects meaningful unresolved visuals; the isolated worker renders eligible region crops (default) or necessary full pages (`rendering-visuals`) into job-owned private staging.
2. Parent-side validation verifies PNG headers, dimensions, SHA-256 digests, and render-plan geometry after clean worker + watchdog exit, and establishes a single `prospectiveSourceId` (`= nativeDocument.id`) bound 1:1 to `jobId`.
3. Eligible verified visual targets are processed sequentially (`extracting-visuals`, reporting bounded `completed / total` counts without fabricated percentages) through `VisualExtractionService`, enforcing the remaining five-minute overall ingestion deadline, 45-second per-request cap, 20-attempt per-document cap, RM2 per-document cap, and configured monthly cap (up to RM30).
4. Canonical normalization (`normalizeHybridPdfDocument`) preserves native segments verbatim (IDs, text, locators, provenance, reading order), applies conservative page-local deduplication to `newlyRecoveredText`, preserves exact table cell display strings (`"20.0"`, `"0"`, `"NA"`, `"-12.5"`, Unicode, whitespace) and blank vs. missing vs. unreadable distinctions, validates mathematical expressions against canonical math rules without speculative repair, records explicit limitations for unsupported figure/chart semantics (such as bidirectional relationships or multi-series approximate strings), rejects mock-derived or mismatched evidence, keeps `optionalInterpretation` strictly excluded from `projectSourceSegmentText()` and `resolveSourceContext()`, remaps all `warningIndex` references, and validates the complete snapshot with `SourceDocumentSchema`.
5. Ordinary visual failures (per-request timeout, invalid provider output, quota refusal, expenditure cap, or durable accounting halt) preserve already recovered native content and finalize a truthful `partial` (or `unusable` if zero usable segments exist) snapshot with linked unresolved visual warnings rather than discarding native text. Decisive budget, quota, or durable accounting faults stop further visual dispatches immediately.

## Persistence, private visual retrieval, and accounting

Uploaded originals are stored under private `.data/sources/`, verified visual PNG assets under `.data/source-visuals/`, and transient job staging under `.data/visual-staging/` (always cleaned up idempotently on completion, failure, or cancellation). SQLite **schema version 5** persists `source_documents`, `source_visual_assets`, `ai_usage_attempts`, and `ai_usage_fault_reconciliations`.

`saveWithVisualAssets` commits the immutable `SourceDocument`, source-to-asset mappings, and `ai_usage_attempts.finalized_source_id` association atomically inside a `BEGIN IMMEDIATE` transaction without altering historical expenditure, token, or accounting-state records. If source persistence fails after vision inference, committed expenditure is never erased.

`GET /api/v1/sources/:sourceId/assets/:assetId` serves retained visual assets strictly for finalized sources by validating both UUIDs, checking exact source-to-asset ownership in SQLite (preventing cross-source access), verifying the canonical `image/png` descriptor, and verifying private file bytes/SHA-256 before responding. Staging files and storage keys are never exposed.

Accounting summaries distinguish **estimated measured AI expenditure**, **potentially chargeable reserved expenditure** (post-dispatch timeouts, cancellations, missing usage, or recovered abandoned reservations — never displayed as zero cost), and **total committed amount**, with an explicit disclaimer that local estimates are not an authoritative Google invoice.

## Offline verification and PF-04.4-C readiness

Run from the repository root after `pnpm check`:

- `pnpm verify:pdf-worker` — supervised worker & active-native cleanup
- `node apps/api/scripts/verify-ingestion.mjs` — native-only ingestion & restart
- `pnpm verify:pdf-assets` — visual rendering, staging ownership & private persistence
- `pnpm verify:vision-provider` — offline Gemini SDK adapter, response v2 validation & SQLite v5 ledger
- `pnpm verify:hybrid-ingestion` — full compiled offline hybrid PDF ingestion over HTTP using real native PDF extraction, verified PNG rendering, `@google/genai` directed strictly to a controlled loopback server, canonical normalization, private PNG asset retrieval, partial recovery, authorization refusal, process restart retrieval, and `resolveSourceContext()`

All B3 verifications are **synthetic offline loopback demonstrations** and do not establish live Gemini model extraction accuracy. Controlled live Gemini demonstration (`PF-04.4-C`) against real authorized documents under operator budget controls remains the next verification milestone.
