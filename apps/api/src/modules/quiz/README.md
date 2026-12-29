# Module 2 — Interactive Source-Based Quiz Generator

`POST /api/v1/quizzes/generate` creates a draft from saved instructional sources. The default generator is deterministic. [OpenAI-compatible generation](../../../../../docs/development/openai-compatible-models.md) uses batches of up to eight questions and saves the complete quiz once it passes validation.

Use contracts from `@paperforge/shared` and the shared AI, document, database and storage services. Avoid imports of other modules' private internals. See the [Module 2 specification](../../../../../docs/modules/02-quiz-generator.md).
