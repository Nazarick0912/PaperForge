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
- `PAPERFORGE_VISION_MODE=openai-compatible` separately enables model-assisted visual extraction for consented hybrid imports. Eligible PDF requests can send verified PNGs of visual regions or full pages and up to 2,048 UTF-8 bytes of nearby native text where applicable. Office requests send eligible embedded images as PNGs without surrounding native text. Use a model that accepts images. Both switches share the same server and model settings when enabled together.

PaperForge tries `json_schema`, then `json_object`, then omits the response format. It moves to the next format only after HTTP 400 or 422 and remembers the successful format for subsequent calls in the same server process. PaperForge validates the returned data locally. Provider and validation errors never fall back to mock generation.

`AI_TIMEOUT_MS` defaults to 120,000 milliseconds and accepts 1,000 through 300,000. The browser allows 310 seconds for a single compatible model operation and 30 minutes for deck generation or revision, which can make multiple calls. Compatible visual requests leave 15 seconds for ingestion to finish. Visuals skipped for time remain unresolved.

Compatible requests do not use PaperForge's MYR budget limits or expenditure ledger. PaperForge does not track or cap bills from your provider. Exams support up to 64 questions, 16 sections and 200 blueprint nodes. Review generated drafts before use.

Opening PaperForge with this build migrates the SQLite database from schema version 13 or earlier to version 14. Older builds cannot open the upgraded database.
