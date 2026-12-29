# Use an OpenAI-compatible model

Set these variables in `apps/api/.env` or in the backend process environment. Restart PaperForge after a change.

## Local server

```dotenv
AI_PROVIDER=openai-compatible
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_MODEL=your-local-model
```

## Hosted server

```dotenv
AI_PROVIDER=openai-compatible
AI_BASE_URL=https://api.example.com/v1
AI_MODEL=your-hosted-model
AI_API_KEY=your-provider-key
```

## Provider settings

Use the server's model ID and API base URL, without `/chat/completions`. PaperForge appends that path and sends the API key as a bearer token when configured.

- `AI_PROVIDER=openai-compatible` enables model generation for exams, quizzes, blueprints and slides. The backend sends task instructions and the selected source evidence to the configured server. Exams send the confirmed blueprint and selected instructional text, blueprints send structural evidence and any educator guidance, quizzes send selected instructional text and settings, and slides send selected text and the relevant deck settings, wording or revision instructions.
- `PAPERFORGE_VISION_MODE=openai-compatible` separately enables model-assisted visual extraction for consented hybrid imports. Eligible PDF requests can send verified PNGs of visual regions or full pages and up to 2,048 UTF-8 bytes of nearby native text where applicable. Office visual requests send eligible embedded images as PNGs. Use a model that accepts images. Both switches share the same server and model settings when enabled together. In that configuration, upload consent also permits an overview request with bounded text from across the document.

PaperForge asks the server to stream answers so a gateway can see progress during long requests. Servers that reply with plain JSON still work. PaperForge records token usage only when the server sends it.

PaperForge tries these settings in order.

1. Stream with `json_schema`.
2. Stream with `json_object`.
3. Stream without a response format.
4. Turn off streaming and omit the response format.

PaperForge moves to the next setting only after a 400 or 422 format error (not size/context-limit errors). It remembers the successful setting until the backend restarts. It validates each answer locally and never substitutes mock output after an error.

Quiz Studio generates up to 64 questions in sequential batches of at most 8. A 30-question quiz takes four model answers before any corrections. Each batch receives the selected evidence, its share of the source targets and short excerpts of earlier questions to help avoid repetition. Each call may incur provider charges.

Exam Studio groups questions into batches of up to 8 questions and 35 marks, keeping main questions together where possible. Both studios validate the complete assessment before saving one draft. If a required batch fails, PaperForge saves no partial draft.

Each batch or past-paper blueprint uses at most two model answers. Requests rejected during format negotiation do not count as answers. PaperForge asks for one correction if an answer fails local validation. If a valid answer misses selected sources, PaperForge can use the second answer to improve coverage. Quiz Studio reserves time for later batches before requesting that revision.

For a past paper, PaperForge checks each mark against the question or part, its continuation, the entries cited for its parent and any per-question rule for the section. A reworded label does not erase a printed mark. Each printed allocation can support one claim, unless it applies to every question. If the value appears only elsewhere or has already been used, the lecturer can confirm or correct the filled value. A conflicting or entirely unsupported mark stays blank.

If a quotation still fails to match after correction, PaperForge drops the quotation and any answering rule or total that depends on it. The affected section or question stays in the draft with a review issue that blocks confirmation. The server log records a `blueprint-extraction` entry with the failing field and reason. It never includes the paper's text or the model's answer. An answer that contradicts the printed answering rule also blocks confirmation. This correction does not apply to the [Gemini blueprint pilot](./blueprint-gemini-pilot.md), which sends one request.

A past-paper request can carry up to 512 AI-read entries from a scan. The 24,000-character limit covers native and AI-read text together. PaperForge limits each request to 96 KiB including the schema and leaves room for a correction. Anything left out is counted in a review issue.

A paper with more than 512 native entries uses a compact format that groups consecutive lines from one page. Shorter papers use it only when AI-read text would otherwise be left out. Every line keeps its own alias, so citations still point to one source segment. A paper that does not fit even then is refused with HTTP 422 before any request is sent. When the AI service refuses a past paper with HTTP 422, the exam composer offers offline extraction beside Retry.

`AI_TIMEOUT_MS` defaults to 120,000 milliseconds and accepts 1,000 through 300,000. It limits each quiz call. Exam and quiz generation each share twice that time, up to 300,000 milliseconds, across all batches, format negotiation and corrections. Streaming does not reset this deadline. PaperForge reports gateway timeouts, including HTTP 408, 504, and 524, as timeouts, server outages as temporary unavailability, and HTTP 413 or context-length rejections as size-limit errors.

The browser allows 310 seconds for a single compatible model operation and 30 minutes for deck generation or revision, which can make multiple calls. The compatible visual reader has a 15-minute deadline per upload and reserves the last 15 seconds for saving. Native-only and Gemini uploads keep their five-minute deadline. The separate 60-second extraction worker limit still applies.

### Visual reading

Set `PAPERFORGE_VISION_CONCURRENCY` to an integer from 1 to 8. The default is 3 simultaneous image requests per upload. Lower it for a busy or memory-constrained server. This setting affects only the compatible visual reader.

The reader prioritizes pages without usable text, then figures, then full-page backgrounds behind readable text. It combines multiple PDF regions on a page into one image and checks for blank pixels before staging. A compatible upload can stage up to 64 images, including retained JPEG originals and their PNG conversions. Each image is limited to 10 MiB and the combined limit is 64 MiB.

The reader retries once if time remains after a timeout, network failure, HTTP 408, 429, server error or a completed answer that fails schema validation. Each answer must pass the same checks. Provider refusals are final. After throttling it reduces concurrency for this upload and waits for `Retry-After`, or one second if the server gives no delay. A rejected credential, unavailable model, payment requirement or explicit quota exhaustion stops new requests. In-flight results still count. Each attempt may incur provider charges. See [visual outcomes](../contracts/source-document.md#visual-reading-outcomes) for skipped and partially read images.

Compatible requests do not use PaperForge's MYR budget limits or expenditure ledger. PaperForge does not track or cap bills from your provider. Exams support up to 64 questions, 16 sections and 200 blueprint nodes. Review generated drafts before use.

Opening PaperForge with this build migrates the SQLite database from schema version 13 or earlier to version 14. Older builds cannot open the upgraded database.
