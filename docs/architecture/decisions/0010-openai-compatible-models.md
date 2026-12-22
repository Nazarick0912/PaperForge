# ADR-0010: OpenAI-compatible model servers

## Status

Implemented, review pending.

## Decision

PaperForge keeps the mock provider as the default and adds an opt-in backend client for OpenAI-compatible chat completions. Educational generation and visual extraction are enabled independently. Both share server and model settings, bounded requests and local response validation. Existing Gemini integrations retain their own settings and accounting.

## Consequences

Operators choose where source evidence is processed and manage any provider charges. Format negotiation handles differences between compatible servers. Failures are surfaced to the workflow without substituting mock output. SQLite schema version 14 records the new provenance values after upgrading from version 13 or earlier.

See the [setup guide](../../development/openai-compatible-models.md).
