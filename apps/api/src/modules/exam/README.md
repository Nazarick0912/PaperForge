# Module 1 — Exam Question Paper Generator

- **Module**: Module 1 (`exam`)
- **Responsibility**: Source-grounded exam question paper blueprint creation, question generation, and exam paper assembly workflows.
- **Provisional reserved API namespace**: `/api/v1/exams` (provisional until Phase 02 API contract approval)
- The backend supports offline blueprint extraction (`POST /api/v1/exams/blueprint-candidates/extract`), durable blueprint drafts, auditable review decisions, and authoritative atomic blueprint confirmation (`/api/v1/exams/blueprint-drafts*`, `/api/v1/exams/blueprints*`), alongside exam draft creation and selective leaf regeneration services. Unimplemented routes including `GET /api/v1/exams` still use the standard structured `404` handler.
- **Specification**: See [Module 1 Specification](../../../../../docs/modules/01-exam-generator.md).
- **Integration rules**: Routes and services in this module use approved contracts from `@paperforge/shared` and the shared backend error, AI, document, and persistence services.

## Extract a candidate

Use `createExamBlueprintExtraction` from `extract-exam-blueprint.ts` with the source repository and one whole-document selection from the structural picker.

```ts
const extract = createExamBlueprintExtraction(local.repositories.sources);
const candidate = await extract([{ documentId }], { signal });
```

The default mode uses `createOfflineBlueprintExtractor()` (deterministic heuristic extraction). For offline AI-assisted contract verification with an injected transport, pass `createGeminiBlueprintExtractor({ transport, ... })` from `services/ai/gemini-blueprint.ts` as the second argument; optional bounded `guidance` can be supplied in the call options. Live Gemini blueprint dispatch is not implemented or authorized in `PF-06.2A`.

The workflow reads the persisted snapshot and checks the returned candidate independently, including when an `ExamBlueprintExtractor` is injected. A candidate remains an unsaved review object. Display its issues alongside the original source warnings. Never pass a candidate directly to generation. Educator confirmation and retention of immutable confirmed snapshots belong to a later workflow.

### HTTP endpoint (`PF-06.3`)

`POST /api/v1/exams/blueprint-candidates/extract` (`routes.ts`) exposes deterministic offline extraction over HTTP under the local-only loopback `Host`, `Origin`, `Cache-Control: no-store`, and `X-PaperForge-Intent: exam-blueprint-extraction` guard (`4 KiB` JSON body cap, `application/json` required, cooperative cancellation, server timeout, and concurrency cap).

- **Request** (`ExamBlueprintExtractionRequestSchema`): strict `{ documentId, mode?: "offline" }`. Rejects unknown fields (including any attempt to supply fabricated source evidence) and any non-`"offline"` mode with `400 VALIDATION_ERROR`.
- **Response** (`ExamBlueprintExtractionResponseSchema`): `{ mode: "offline", candidate }`. Reads the persisted snapshot from SQLite without creating or modifying blueprints, assessments, or usage ledger rows.
- **Error mapping**: `400` (`INVALID_JSON` / `VALIDATION_ERROR`), `403` (local-only guard), `404` (missing persisted source), `408` (cancelled or timed out), `409` (concurrency limit reached), `413` (oversized request body), `422` (`unusable` source, missing supported native evidence, source limit exceeded, or `INVALID_OUTPUT`), `500` (sanitized internal error).

### Durable drafts & blueprint confirmation (`PF-06.4A`)

Protected under the local-only loopback `Host`, `Origin`, `Cache-Control: no-store`, and `X-PaperForge-Intent: exam-blueprint-lifecycle` guard (`routes.ts`, `blueprint-lifecycle.ts`, SQLite schema `v8`):

- `POST /api/v1/exams/blueprint-drafts`: Creates a durable working draft (`revision = 1`) from one persisted whole source document via `createExamBlueprintExtraction` (server-owned `originalCandidate`; clients cannot inject candidates or findings).
- `GET /api/v1/exams/blueprint-drafts` and `GET /api/v1/exams/blueprint-drafts/:draftId`: Lists and retrieves saved working drafts with immutable `originalCandidate`, persisted `reviewDecisions`, backend-evaluated `eligibility`, and linked `confirmations`.
- `PUT /api/v1/exams/blueprint-drafts/:draftId`: Saves working-draft edits and review decisions with optimistic concurrency (`expectedRevision`; `409` on stale revision without mutating state) and scoped target context fingerprints (`computeExamBlueprintFindingContextFingerprint`) so subsequent relevant edits mark prior decisions outdated.
- `POST /api/v1/exams/blueprint-drafts/:draftId/confirm`: Independently validates the exact persisted revision (canonical `ExamBlueprintSchema`, exact `BigInt` marks, answering policies, hierarchy/256 KiB limits, source integrity, and up-to-date resolution of all mandatory blocking findings) and atomically inserts a fresh-UUID canonical `ExamBlueprint` into `exam_blueprints` plus an immutable audit record into `exam_blueprint_confirmations` (`UNIQUE (draft_id, draft_revision)` prevents duplicate confirmation; SQLite triggers enforce confirmed snapshot immutability).
- `GET /api/v1/exams/blueprints` and `GET /api/v1/exams/blueprints/:blueprintId`: Lists and inspects immutable confirmed blueprint snapshots with their frozen review-decision audit trail.

No configuration, SDK, expenditure guard or assessment repository is required for offline or injected-provider extraction. See the [structural evidence and structured AI extraction policy](../../../../../docs/development/educational-generation.md#offline-blueprint-extraction) for supported forms, provider contract versions, verified association rules, limits, and `PF-06.2B` live prerequisites.

## Generate a draft

Compose `createExamDraftGenerator(local.repositories)` with an open local persistence instance. Supply an educator-confirmed blueprint and a nonempty selection of persisted instructional references. The default service writes a draft titled `[Deterministic mock] …` after checking canonical validation, blueprint conformity, and citation eligibility. Its excerpt-based answers and rubrics require educator review. A citation establishes membership in the admitted selection.

Instructional references select a scope. The [passage packer](../../../../../docs/architecture/decisions/0012-source-understanding.md#retrieval-for-generation) includes compact structured evidence and AI-recovered text. Blueprint structural sources remain excluded. Generation requests and canonical drafts each have a 512 KiB limit. For a large scope, send the blueprint ID and instructional references as JSON to `POST /api/v1/exams/generation/capabilities` with the same intent header as generation.

A successful insert through `assessments.create` (or `assessments.createGeneratedExam` for HTTP generation with atomic SQLite v14 provenance) ends the operation. An existing draft keeps its content if another creation uses the same ID, including a case variant. The draft can be retrieved by ID, and `assessments.save` remains available for updates.

### Examination generation HTTP endpoints (`PF-06.4B` + `PF-06.4C`)

Protected under the local-only loopback `Host`, `Origin`, `Cache-Control: no-store`, and `X-PaperForge-Intent: exam-generation` guard (`routes.ts`, `live-exam-generation.ts`, SQLite schema `v14`):

- `GET /api/v1/exams/generation/capabilities`: Read-only availability check (`?blueprintId=<uuid>&ref=<docId>|<docId>:<segId>`). Reports default `"mock"` posture, server-side live Gemini enablement/authorization/budget state, and disclosure parameters without exposing credentials or private authorization identifiers.
- `POST /api/v1/exams/generate`: Validates the confirmed blueprint and instructional selection. An omitted mode uses the configured generator (offline mock by default, or `openai-compatible`). An explicit non-Gemini mode must match that generator. A live Gemini request requires server authorization, `mode: "live-gemini"`, `externalProviderAcknowledged: true`, and a UUIDv4 `requestId`. The API saves the assessment and immutable generation provenance together through `assessments.createGeneratedExam()`. Never silently substitutes mock for a refused live request.
- `POST /api/v1/exams/generate/recover`: Strict synchronous recovery-only lookup for an already committed live Gemini draft by `{ blueprintId, instructionalReferences, requestId }`. Never reserves expenditure, consumes authorization, or calls Gemini when absent (`404`).
- `GET /api/v1/exams/assessments` & `GET /api/v1/exams/assessments/:assessmentId`: Lists and retrieves persisted examination assessments with truthful three-way `generationProvenance` (`"mock" | "live-gemini" | "unknown"`), ready for Module 3 `/editor/:assessmentId` editing and PDF export.

For guarded live Gemini configuration, single-use authorization, accounting, and stop conditions, see [educational-gemini-pilot.md](../../../../../docs/development/educational-gemini-pilot.md). For selective regeneration and the shared quiz and slide service boundaries, see the [educational generation integration guide](../../../../../docs/development/educational-generation.md).
