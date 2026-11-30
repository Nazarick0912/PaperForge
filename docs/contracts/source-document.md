# `SourceDocument` Domain Contract (`PF-02.2`)

> **Status**: Implemented in `@paperforge/shared` (`PF-02.2-B`) and independently technically accepted (`PF-02.2-C`: `ACCEPT WITH NON-BLOCKING OBSERVATIONS`; minor observations `OBS-P02-006` and `OBS-P02-007` resolved in `PF-02.2-R1`). Individual module-owner review for Modules 2–4 remains pending. This contract defines normalized source-document data shapes, invariants, and pure reference resolution only — actual document ingestion, extraction libraries, file uploads, and persistence are **not** implemented here (see [ADR-0005](../architecture/decisions/0005-document-ingestion-scope.md) and [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md)).

## 1. Purpose

`SourceDocument` is PaperForge's first educational domain contract in `@paperforge/shared`. It provides a single normalized, runtime-independent representation of text extracted from educator-supplied `PDF`, `DOCX`, and `PPTX` documents so downstream authoring modules do not couple to parser libraries, raw binary files, storage layouts, or AI providers.

## 2. Relationship to Modules 1–4

- **Module 1 (Exam Generator)**: Consumes instructional `SourceDocument` inputs for question/marking-scheme grounding and optional past-year examination `SourceDocument` inputs for blueprint extraction (blueprint interpretation remains a Module 1 responsibility separate from document extraction).
- **Module 2 (Quiz Generator)**: Consumes instructional `SourceDocument` inputs to generate formative quizzes, suggested answers, explanations, and available source references.
- **Module 4 (Slide Generator)**: Consumes instructional `SourceDocument` inputs to generate slide outlines and modular teaching slide decks.
- **Module 3 (Unified Assessment Editor & Export Engine)**: Does not perform ingestion, but will preserve available `SourceReference` links carried on assessment items across editing and export without implying that educator-edited text remains factually re-verified.

## 3. Public Contracts and Fields

All schemas, inferred TypeScript types, and the reference utility are implemented in `packages/shared/src/schemas/source-document.ts` and exported exclusively through the public `"@paperforge/shared"` entry point (`packages/shared/src/index.ts`). All object schemas are strict (`z.strictObject`) and reject unknown fields (`SRC-INV-11`).

| Exported Schema               | Inferred Type           | Shape & Validation Rules                                                                                                                                                                                                                                                                                                            |
| ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SourceDocumentFormatSchema`  | `SourceDocumentFormat`  | Enum: `"pdf" \| "docx" \| "pptx"`.                                                                                                                                                                                                                                                                                                  |
| `ExtractionStatusSchema`      | `ExtractionStatus`      | Enum: `"ready" \| "partial" \| "unusable"`.                                                                                                                                                                                                                                                                                         |
| `SourceLocatorSchema`         | `SourceLocator`         | Discriminated union on `kind` (see Section 4).                                                                                                                                                                                                                                                                                      |
| `SourceSegmentSchema`         | `SourceSegment`         | `{ id: UUIDv4, text: non-whitespace string, locator?: SourceLocator }`. Preserves exact accepted text (leading/trailing whitespace, newlines, Unicode, math symbols) without trimming. Canonical ordering comes from the parent `segments` array; no `order`/`index`/`position` field exists.                                       |
| `ExtractionWarningCodeSchema` | `ExtractionWarningCode` | Enum of 6 domain warning codes (see Section 6).                                                                                                                                                                                                                                                                                     |
| `ExtractionWarningSchema`     | `ExtractionWarning`     | `{ code: ExtractionWarningCode, message: non-whitespace string, locator?: SourceLocator }`. Preserves exact message text. Warnings do not need to reference an existing segment.                                                                                                                                                    |
| `SourceDocumentSchema`        | `SourceDocument`        | `{ id: UUIDv4, fileName: non-whitespace string, format: SourceDocumentFormat, status: ExtractionStatus, segments: SourceSegment[], warnings: ExtractionWarning[] }`. Enforces cross-field invariants `SRC-INV-01`–`SRC-INV-09` and `SRC-INV-11`. `fileName` is display metadata only, not a trusted filesystem path or storage key. |
| `SourceReferenceSchema`       | `SourceReference`       | `{ documentId: UUIDv4, segmentId?: UUIDv4 }`. Omitting `segmentId` indicates a document-level reference. Never duplicates source text, `fileName`, or `locator`.                                                                                                                                                                    |

## 4. Supported Locator Types

`SourceLocatorSchema` uses `kind` as a discriminator with one-based positive safe integer numbers (`SRC-INV-05`):

| Document `format` | Allowed `locator.kind` | Numeric Field     | Notes                                                                                                                   |
| ----------------- | ---------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `"pdf"`           | `"pdf-page"`           | `pageNumber`      | Positive safe integer (`>= 1`).                                                                                         |
| `"pptx"`          | `"pptx-slide"`         | `slideNumber`     | Positive safe integer (`>= 1`). Multiple segments may share the same slide.                                             |
| `"docx"`          | `"docx-paragraph"`     | `paragraphNumber` | Positive safe integer (`>= 1`). Optional; supply only when a future adapter can establish paragraph numbering reliably. |

- **Format compatibility (`SRC-INV-04`)**: Every present `segment.locator` and `warning.locator` must match the parent document's `format`.
- **Omission over fabrication (`SRC-INV-12`)**: A missing locator is represented by omitting `locator`. Missing locators are structurally valid for all formats and do not automatically require a warning. Future extraction adapters must never invent page, slide, or paragraph numbers when provenance cannot be reliably recovered (this adapter-honesty obligation cannot be enforced by Zod alone).
- **Non-contiguous and repeated locators**: Multiple segments may share a locator, and locators need not be contiguous.

## 5. Extraction Status Semantics

`SourceDocumentSchema` enforces the following status truth table (`SRC-INV-06`–`SRC-INV-09`) without silently repairing inconsistent objects:

| `status`     | Meaning                                                                                                                 | `segments` | `warnings` | `NO_USABLE_TEXT` |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- | ---------- | ---------- | ---------------- |
| `"ready"`    | Usable extracted text with no reported extraction limitations (does **not** guarantee complete visual/layout fidelity). | `>= 1`     | `=== 0`    | Forbidden        |
| `"partial"`  | Usable extracted text accompanied by one or more reported extraction limitations.                                       | `>= 1`     | `>= 1`     | Forbidden        |
| `"unusable"` | No usable text recovered (for example, an image-only scanned PDF without OCR).                                          | `=== 0`    | `>= 1`     | Required         |

Operational failures (parser crashes, timeouts, file-access errors) and upload/processing lifecycle states are explicitly outside `ExtractionStatus` and belong to future service contracts (`PF-02.7` / Phase 04).

## 6. Extraction Warning Codes

| Code                     | Meaning                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------ |
| `UNREADABLE_CONTENT`     | A portion of the source could not be read.                                                             |
| `OMITTED_VISUAL_CONTENT` | Images, diagrams, or other visual content were omitted.                                                |
| `LAYOUT_UNCERTAIN`       | Original layout or reading order may not be preserved.                                                 |
| `PROVENANCE_UNAVAILABLE` | Relevant source location could not be recovered.                                                       |
| `NO_USABLE_TEXT`         | No usable extracted text was recovered (required on `"unusable"`, forbidden on `"ready"`/`"partial"`). |
| `OTHER_LIMITATION`       | Another known extraction limitation.                                                                   |

A warning may carry a locator referring to an original page, slide, or paragraph that produced no extracted segment (for example, an unreadable page 3 in a partial PDF). Provider-specific warning codes are prohibited.

## 7. Stable Extraction Snapshot Identity

- Document `id` and segment `id` values must be valid RFC 4122 / RFC 9562 **UUID v4** strings (`SRC-INV-01`: version nibble `4`, variant nibble `8`, `9`, `a`, or `b`, case-insensitively).
- Segment IDs must be unique within a document (`SRC-INV-02`), checked with case-insensitive UUID comparison so letter casing cannot bypass uniqueness.
- Each `SourceDocument` represents an immutable extraction snapshot: re-extracting the same file later produces a distinct `SourceDocument` with a new document UUID and new segment UUIDs. References to Snapshot A must not silently resolve against Snapshot B.
- IDs must never be derived from array positions, filenames, page/slide numbers, or auto-increment database keys.

## 8. Reference Resolution Semantics

```ts
import {
  SourceDocumentSchema,
  SourceReferenceSchema,
  sourceReferenceResolves,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
```

`sourceReferenceResolves(reference: SourceReference, document: SourceDocument): boolean` is a pure, runtime-independent utility (`SRC-INV-10`):

1. Returns `false` if `reference.documentId` does not match `document.id` (case-insensitive UUID comparison).
2. Returns `true` if `document.id` matches and `reference.segmentId` is omitted (document-level reference — allowed even for `"unusable"` documents for diagnostic or historical traceability; generation eligibility is a separate concern).
3. Returns `true` when `reference.segmentId` is supplied if and only if a segment with a matching UUID (case-insensitive) exists in `document.segments`, regardless of segment ordering.
4. Never mutates inputs and performs no filesystem, database, or network I/O.

## 9. Structural vs. Referential Validation

- **Structural validation** (`SourceDocumentSchema`, `SourceReferenceSchema`): Verifies field types, strict object shapes, UUID v4 syntax/version/variant, non-whitespace strings, locator numbers, format compatibility, segment ID uniqueness, and status-vs-warning consistency on each value independently. A structurally valid `SourceReference` does **not** guarantee that the target document or segment exists.
- **Referential validation** (`sourceReferenceResolves`): Verifies that a structurally validated `SourceReference` points to the given `SourceDocument` and, when `segmentId` is provided, to an existing segment within that snapshot.

## 10. Representative Synthetic Fixtures

Reusable, deterministic, non-confidential synthetic fixtures live under `packages/shared/tests/fixtures/source-documents/` (not compiled into `dist/` and not exposed as production runtime exports):

- `ids.ts`: Deterministic synthetic UUID v4 constants.
- `documents.ts`:
  - **Fixture A (`readablePdfFixture`)**: Ready PDF with multiple located segments and zero warnings (plus `readablePdfReextractedFixture` illustrating distinct extraction-snapshot identity).
  - **Fixture B (`partialPdfFixture`)**: Partial PDF with an omitted page (`page 3`) and a warning referencing that omitted page without a segment.
  - **Fixture C (`unusableScannedPdfFixture`)**: Unusable scanned PDF outcome with zero segments, `NO_USABLE_TEXT`, and a visual-content warning (models an extraction outcome, not OCR).
  - **Fixture D (`readableDocxFixture`)**: Ready DOCX mixing paragraph-located and unlocated segments.
  - **Fixture E (`readablePptxFixture`)**: Ready PPTX with multiple segments sharing the same slide locator (`slide 2`).
  - **Fixture F (`unavailableProvenanceFixture`)**: Partial DOCX with usable content, omitted locators, and `PROVENANCE_UNAVAILABLE`.
- `references.ts` (**Fixture G — `sourceReferenceFixtures`**): Valid document-level, valid segment-level, incorrect document, nonexistent segment, and foreign-document segment references.

Module developers may inspect these fixtures as canonical examples or copy their shapes into module-local deterministic substitutes without importing private files from `packages/shared/tests/`.

## 11. Explicit Exclusions and Known Limitations

Excluded from `SourceDocument` by design:

- Raw file bytes, Base64 upload payloads, local filesystem paths, storage keys, content hashes, upload timestamps, lifecycle/processing states, database record IDs distinct from `id`, parser-specific metadata, AI-provider metadata, user/ownership fields, and duplicated full-text fields.
- Known contract-level limitation: Zod cannot verify whether a syntactically valid locator accurately reflects the source file (`SRC-INV-12`), nor whether extracted text accurately matches an underlying binary document; those properties depend on future Phase 04 extraction adapters and fixture benchmarks.

## 12. Responsibilities Deferred to Later Milestones

- **Phase 02 (`PF-02.7`)**: Backend-local document-ingestion service interface (`DocumentExtractor`), `ServiceError`, pure `resolveSourceContext`, and isolated deterministic fixture factory (`createServiceFixtures()`) technically accepted in `PF-02.7-R1-V` (`PF-02.7-D` `REQUEST CORRECTIONS` resolved in `PF-02.7-R1`; `OBS-P02-019`–`021` closed; module-owner review pending; see [Backend Service Interfaces](./service-interfaces.md)); operational parsers and `AI_PROVIDER=mock` belong to Phases 04–05.
- **Phase 03 (`DEC-001`, `OBS-001`)**: SQLite persistence models, tables, migrations, `.data/` private file storage, and raw-file retention decisions.
- **Phase 04 (`DEC-002`)**: Extraction library benchmarking (`unpdf`, `Mammoth`, `MarkItDown` with explicit Python architectural review if considered), binary file upload handling, parser adapters, and real extraction accuracy verification (OCR and diagram parsing remain deferred under `DEF-002`).
- **Phase 05 (`DEC-003`)**: Shared AI-provider abstraction (`AI_PROVIDER=mock` first, then evaluated Gemini free-tier options). Before invoking an educational generation service, application orchestration loads the relevant validated `SourceDocument` snapshots and resolves the permitted `SourceContext` via `resolveSourceContext` from the educator's selected references (keeping structural and instructional contexts distinct). Educational generation services consume this projected `SourceContext` rather than complete `SourceDocument` snapshots; future permitted-provenance verification against the authorized `SourceContext` remains mandatory in Phase 05 generation orchestration, and metadata/segment projection reduces accidental disclosure without establishing a complete confidentiality guarantee.
