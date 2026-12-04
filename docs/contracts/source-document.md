# `SourceDocument` Domain Contract (`PF-02.2` + `PF-04.2` Hybrid Ingestion Extension)

> **Status**:
>
> - **Core contract (`PF-02.2`)**: Implemented in `@paperforge/shared` (`PF-02.2-B`) and independently technically accepted (`PF-02.2-C` / `PF-02.2-R1`; individual Module 2–4 owner review remains pending).
> - **Hybrid ingestion extension (`PF-04.2`)**: Implements approved `DEC-002` (4 December 2026) and `PF42-D01`–`PF42-D06` in `PF-04.2-B` ([ADR-0009](../architecture/decisions/0009-hybrid-document-ingestion-contracts.md)). **Independent technical acceptance review and individual Module 2–4 owner review remain pending.**
> - **Operational boundary**: This contract defines runtime-independent Zod schemas, invariants, pure reference resolution, and deterministic compatibility text projection only — operational `PDF`/`DOCX`/`PPTX` parsers, visual rendering, Gemini multimodal inference, physical visual asset storage, and upload HTTP routes belong to `PF-04.3` / `PF-04.4` and Phase 05.

## 1. Purpose

`SourceDocument` provides a single normalized, runtime-independent representation of educator-supplied `PDF`, `DOCX`, and `PPTX` materials so downstream authoring modules (Modules 1, 2, and 4) and the unified assessment editor (Module 3) never couple to concrete document parsers, raw binaries, private storage layouts, or AI providers.

Under approved `DEC-002` ([ADR-0009](../architecture/decisions/0009-hybrid-document-ingestion-contracts.md)), `SourceDocument` preserves full backward compatibility for legacy text-only snapshots while supporting an optional versioned `ingestion` extension (`PF42-D01`) capable of representing native text, AI-recovered text, structured tables, mathematical expressions, figure/diagram observations, chart observations, detailed source provenance, visual asset descriptors, auxiliary content, and unresolved meaningful visual records.

## 2. Relationship to Modules 1–4

- **Module 1 (Exam Generator)**: Consumes instructional `SourceDocument` inputs (and optional past-year examination `SourceDocument` inputs for blueprint extraction) through `resolveSourceContext()`. Blueprint interpretation remains a Module 1 responsibility separate from document extraction.
- **Module 2 (Quiz Generator)**: Consumes instructional `SourceDocument` inputs through `resolveSourceContext()` to generate formative quizzes, suggested answers, explanations, and available `SourceReference` links.
- **Module 4 (Slide Generator)**: Consumes instructional `SourceDocument` inputs through `resolveSourceContext()` to generate slide outlines and teaching slide decks.
- **Module 3 (Unified Assessment Editor & Export Engine)**: Does not perform ingestion, and preserves `SourceReference` links carried on assessment items across editing and export without implying modified text remains factually re-verified.
- **Output-domain boundary**: Enabling visual asset descriptors in `SourceDocument.ingestion` does **not** add image blocks or source-asset references to `PortableContent`, `ExamAssessment`, `QuizAssessment`, or `SlideDeck`. Output-domain media reuse requires a separate demonstrated module requirement and coordinated review.

## 3. Public Contracts and Exports

All schemas, constants, inferred TypeScript types, and pure utilities are exported exclusively through `"@paperforge/shared"` (`packages/shared/src/index.ts`). Source files live in:

- `packages/shared/src/schemas/source-primitives.ts` (internal base primitives avoiding circular imports)
- `packages/shared/src/schemas/source-ingestion.ts` (`PF-04.2` structured ingestion schemas and bounds)
- `packages/shared/src/schemas/source-projection.ts` (`PF-04.2` deterministic text projection utilities)
- `packages/shared/src/schemas/source-document.ts` (composed `SourceDocumentSchema`, cross-field invariants, and `sourceReferenceResolves`)

All object schemas use `z.strictObject` and reject unknown fields (`SRC-INV-11`).

### 3.1 Preserved Core Exports (`PF-02.2` — 9 Runtime Exports)

| Exported Symbol               | Inferred Type           | Shape & Validation Rules                                                                                                                                                      |
| ----------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SourceDocumentFormatSchema`  | `SourceDocumentFormat`  | Enum: `"pdf" \| "docx" \| "pptx"`.                                                                                                                                            |
| `ExtractionStatusSchema`      | `ExtractionStatus`      | Enum: `"ready" \| "partial" \| "unusable"` (unchanged; operational job states remain excluded).                                                                               |
| `SourceLocatorSchema`         | `SourceLocator`         | Discriminated union on `kind`: `pdf-page`, `pptx-slide`, `docx-paragraph` (unchanged; zero added fields).                                                                     |
| `SourceSegmentSchema`         | `SourceSegment`         | `{ id: UUIDv4, text: non-whitespace string, locator?: SourceLocator }` (unchanged; zero added fields; preserves exact whitespace/Unicode/symbols).                            |
| `ExtractionWarningCodeSchema` | `ExtractionWarningCode` | Enum of 6 domain warning codes (unchanged).                                                                                                                                   |
| `ExtractionWarningSchema`     | `ExtractionWarning`     | `{ code, message, locator? }` (unchanged).                                                                                                                                    |
| `SourceDocumentSchema`        | `SourceDocument`        | `{ id, fileName, format, status, segments, warnings, ingestion? }`. Enforces legacy `SRC-INV-*` invariants and, when `ingestion` is present, enriched `ING-INV-*` invariants. |
| `SourceReferenceSchema`       | `SourceReference`       | `{ documentId: UUIDv4, segmentId?: UUIDv4 }` (unchanged; zero added fields).                                                                                                  |
| `sourceReferenceResolves`     | Function                | Pure case-insensitive UUID resolver against `document.id` and `document.segments`. Auxiliary IDs never resolve as segments.                                                   |

### 3.2 Hybrid Ingestion Extension Exports (`PF-04.2` — 49 Runtime Exports)

- **Version & Complexity Constants (4)**: `SOURCE_INGESTION_SCHEMA_VERSION` (`1`), `MAX_SOURCE_TABLE_ROWS` (`500`), `MAX_SOURCE_TABLE_COLUMNS` (`100`), `MAX_SOURCE_TABLE_GRID_SLOTS` (`10_000`).
- **Origin, Uncertainty & Interpretation (5)**: `SourceExtractionOriginSchema`, `SourceAiExtractionProvenanceSchema`, `SourceUncertaintyLevelSchema`, `SourceEvidenceUncertaintySchema`, `SourceOptionalInterpretationSchema`.
- **Detailed Provenance (6)**: `SourceNormalizedBoundingBoxSchema`, `SourcePdfProvenanceSchema`, `SourceDocxSectionSchema`, `SourceDocxProvenanceSchema`, `SourcePptxProvenanceSchema`, `SourceDetailedProvenanceSchema`.
- **Visual Asset Descriptors (3)**: `SourceVisualAssetKindSchema`, `SourceVisualAssetDerivationSchema`, `SourceVisualAssetSchema`.
- **Structured Tables (4)**: `SourceTableCellRoleSchema`, `SourceTableCellContentSchema`, `SourceTableCellSchema`, `SourceTableSchema`.
- **Mathematical Expressions (5)**: `SourceNativeMathFormatSchema`, `SourceNativeMathRepresentationSchema`, `SourceEquationLatexDerivationSchema`, `SourceEquationLatexSchema`, `SourceEquationSchema`.
- **Figure / Diagram Observations (4)**: `SourceFigureComponentSchema`, `SourceFigureRelationshipDirectionSchema`, `SourceFigureRelationshipSchema`, `SourceFigureObservationSchema`.
- **Chart Observations (4)**: `SourceChartTypeSchema`, `SourceChartAxisSchema`, `SourceChartDataPointSchema`, `SourceChartObservationSchema`.
- **Segment Evidence, Auxiliary, Unresolved & Container (12)**: `SourceSegmentEvidenceKindSchema`, `SourceTextSegmentEvidenceSchema`, `SourceTableSegmentEvidenceSchema`, `SourceEquationSegmentEvidenceSchema`, `SourceFigureSegmentEvidenceSchema`, `SourceChartSegmentEvidenceSchema`, `SourceSegmentEvidenceSchema`, `SourceAuxiliaryContentKindSchema`, `SourceAuxiliaryContentSchema`, `UnresolvedSourceVisualReasonCodeSchema`, `UnresolvedSourceVisualSchema`, `SourceIngestionDetailsSchema`.
- **Deterministic Projection Utilities (2)**: `projectSourceSegmentText`, `projectSourceTableText` (with `ProjectSourceSegmentTextOptions` type).

## 4. Compatibility Model: Backward vs. Forward Compatibility

- **Legacy backward compatibility**: Updated `@paperforge/shared` accepts every previously valid Phase 02 / Phase 03 `SourceDocument` snapshot unchanged. When `ingestion` is omitted, no synthetic `ingestion` object is populated, no legacy segments are reclassified as `"native"`, and historical persisted snapshots are never mutated.
- **Older-reader forward incompatibility**: Because `SourceDocumentSchema` enforces `z.strictObject`, **older revisions of `@paperforge/shared` reject newly enriched snapshots carrying the `ingestion` property**. All four team members must update to the same `@paperforge/shared` revision before exchanging enriched snapshots.

## 5. Optional Ingestion Extension & Evidence Cardinality (`PF42-D01`, `PF42-D02`)

```ts
interface SourceIngestionDetails {
  version: 1;
  segmentEvidence: SourceSegmentEvidence[];
  visualAssets: SourceVisualAsset[];
  auxiliaryContent: SourceAuxiliaryContent[];
  unresolvedVisuals: UnresolvedSourceVisual[];
}
```

When `document.ingestion` is present, `SourceDocumentSchema` enforces:

1. **Exact 1:1 coverage (`ING-INV-03`)**: Every canonical segment in `document.segments` has exactly one corresponding record in `ingestion.segmentEvidence`, and every record in `segmentEvidence` references an existing canonical segment (case-insensitive UUID comparison). Duplicate segment links (including case-only duplicates) are rejected.
2. **Single reading order**: `segmentEvidence[i].segmentId` must match `segments[i].id` (case-insensitively) for every index `i`, preventing a second conflicting reading order.
3. **Asset-only & unusable documents**: Visual assets, auxiliary content, and unresolved visuals may exist when `segments` and `segmentEvidence` are both `[]` (under `status: "unusable"` with `NO_USABLE_TEXT`).
4. **Disjoint snapshot UUIDs**: Within an enriched snapshot, entity IDs across `document.id`, `segments[*].id`, `visualAssets[*].id`, `auxiliaryContent[*].id`, and `unresolvedVisuals[*].id` must be unique and disjoint (case-insensitively).

## 6. Extraction Origin, AI Provenance, & Mock Isolation (`PF42-D05`)

- `SourceExtractionOriginSchema`: `"native" | "ai"`. Legacy snapshots without `ingestion` have no origin metadata (do not invent `"native"`).
- **Native origin (`"native"`)**: Direct document parsing or structural recovery. `aiProvenance` is forbidden. For `kind: "text"`, `recoveredText` is forbidden so canonical `segment.text` remains the sole authoritative text store without duplication.
- **AI origin (`"ai"`)**: Multimodal visual inference. Requires `aiProvenance` (`{ provider, model, promptVersion?, responseSchemaVersion? }`) and at least one resolved `visualAssetId`. For `kind: "text"`, requires `recoveredText`. Raw provider responses, API credentials, and billing/token fields are rejected by `z.strictObject`.
- **Mock isolation (`PF42-D05`)**: No `"mock"` origin enum value exists. `SourceAiExtractionProvenanceSchema` rejects mock identifiers in `provider` and `model` (matching token-bounded `mock` case-insensitively). Synthetic contract fixtures may model valid `"native"` or `"ai"` shapes strictly for schema testing without claiming real extraction or inference occurred.
- **Optional interpretation**: `SourceSegmentEvidence.interpretation` (`{ summary, notes? }`) is strictly separated from factual `content`, `uncertainty` (`{ level: "low" | "medium" | "high", notes }`), and `limitations`, and is excluded from both default deterministic text projection and `SourceContext`.

## 7. Structured Educational Content Contracts

### 7.1 Structured Tables (`PF42-D03`)

- `SourceTableSchema`: `{ rowCount, columnCount, cells, caption? }`.
- `SourceTableCellSchema`: one-based positive safe integers `{ row, column, rowSpan, columnSpan }`, `role: "header" | "data"`, and discriminated `content`:
  - `{ state: "text", text: non-whitespace string }` (preserves `"20.0"`, `"0"`, `"NA"`, negative numbers, intervals, Unicode, math notation, and significant whitespace verbatim; never converts to JS numbers)
  - `{ state: "empty" }` (blank cells must use `"empty"`, never whitespace-only `"text"`)
  - `{ state: "unreadable" }` (explicitly distinguishes unreadable cells from empty cells and literal text such as `"[UNREADABLE]"`)
- **Grid & bounded complexity invariants**:
  - Rejects `rowCount > 500`, `columnCount > 100`, `BigInt(rowCount) * BigInt(columnCount) > 10_000`, or `cells.length > 10_000` **before** allocating any grid occupancy buffer.
  - Rejects out-of-bounds anchors, spans extending beyond declared dimensions (checked with `BigInt`), duplicate anchors, overlapping merged spans, incomplete grid coverage (omitted cells are never inferred as empty), and tables containing zero `"text"` cells.
  - Incoming `cells` array order is preserved as stored JSON; deterministic projection always emits cells in canonical row-major `(row ASC, column ASC)` order.

### 7.2 Mathematical Expressions

- `SourceEquationSchema`: `{ displayText?, latex?: { source, derivation: "native" | "inferred" | "normalized" }, nativeRepresentation?: { format: "omml" | "mathml" | "asciimath" | "other", source }, isApproximate? }`.
- Requires at least one of `displayText`, `latex`, or `nativeRepresentation` (no fabricated LaTeX when only native OMML/MathML or partial notation exists).
- Preserves exact characters (`X` vs `\bar{X}`, `<` vs `<=`, `+/-`, subscripts/superscripts, negative signs, decimal formatting) without solving or normalizing.
- Cross-origin rules: `"native"` evidence forbids `latex.derivation === "inferred"`; `"ai"` evidence forbids `latex.derivation === "native"` and `nativeRepresentation`.

### 7.3 Figure & Diagram Observations

- `SourceFigureObservationSchema`: `{ caption?, visibleLabels, components, relationships, unreadableElements? }`.
- Enforces unique local `component.id` values within the observation, valid `fromComponentId`/`toComponentId` resolution against local components, explicit `direction: "directed" | "undirected" | "unknown"`, and at least one observable fact.
- Supports diagrams whose visible labels exist without connecting arrows (e.g., `relationships: []` paired with `unreadableElements` and `uncertainty`), without fabricating scientifically plausible arrows.

### 7.4 Chart Observations

- `SourceChartObservationSchema`: `{ chartType, title?, xAxis?, yAxis?, categories?, seriesLabels?, observedValues, trends? }`.
- `xAxis` and `yAxis` are optional and carry `scaleAvailable: boolean` (so charts lacking a numerical y-axis scale are represented honestly without fabricating scores or fake extraction warnings).
- `SourceChartDataPointSchema` discriminates `precision: "exact"` (`valueText`, optional `unit`) from `precision: "approximate"` (`estimate`, required `basis` qualification).

## 8. Detailed Source Provenance & Format Consistency

Preserves `SourceLocatorSchema` unchanged while adding format-discriminated `SourceDetailedProvenanceSchema`:

| Format   | `granularity` values                          | Key Fields & Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `"pdf"`  | `"page" \| "region"`                          | `pageNumber >= 1`. `"page"` forbids `bounds` and `regionId`; `"region"` requires `bounds` (optional `regionId`).                                                                                                                                                                                                                                                                                                                                                                                       |
| `"docx"` | `"structural-element"`                        | `section` (`body \| header \| footer \| footnote \| endnote \| comment \| textbox \| other`), `elementId`, optional `paragraphNumber`, `structuralOrder`, `sourcePart`, `relationshipId`. Physical page numbers and `bounds` forbidden. `paragraphNumber` represents a reliable 1-based top-level `body` paragraph index only and is forbidden outside `section: "body"`. Auxiliary-only sections (`header`, `footer`, `footnote`, `endnote`, `comment`) are forbidden on canonical `segmentEvidence`. |
| `"pptx"` | `"slide" \| "region" \| "structural-element"` | `slideNumber >= 1` (actual presentation sequence, never derived from `slideN.xml`). `"slide"` forbids `bounds`/`shapeId`/`shapeName`; `"structural-element"` requires `shapeId` and forbids `bounds`; `"region"` requires `bounds`.                                                                                                                                                                                                                                                                    |

- **Normalized coordinates**: Finite numbers satisfying `0 <= x0 < x1 <= 1` and `0 <= y0 < y1 <= 1` with top-left displayed-page/slide origin.
- **Cross-field agreement**: Every detailed provenance in `segmentEvidence`, `visualAssets`, `auxiliaryContent`, and `unresolvedVisuals` must match `document.format`. Whenever both a canonical `SourceLocator` and a detailed provenance supply comparable location data (PDF page, PPTX slide, or DOCX body paragraph), they must agree exactly.
- **Structural vs. byte-level verification**: Zod validates syntax, bounds, granularity, and internal cross-references only; proving that provenance matches the actual underlying PDF/DOCX/PPTX bytes belongs to Phase 04 adapter benchmarks and runtime ingestion verification.

## 9. Visual Asset Descriptors

`SourceVisualAssetSchema` is a discriminated union on `kind`:

- `"embedded-original"`: Original embedded media extracted from the source package/stream. Forbids `derivedFrom`.
- `"rendered-page"`: Full PDF page or PPTX slide rendered directly from the source document (a source-derived visual rendering, not original embedded image bytes). Forbids `derivedFrom`; requires PDF `"page"` or PPTX `"slide"` provenance.
- `"rendered-region"`: Rendered PDF/PPTX region (directly rendered or optionally cropped via `derivedFrom`). Requires PDF or PPTX `"region"` provenance.
- `"derived-image"`: Transformed image (e.g., EMF-to-PNG conversion, rotation, upscaling). Requires `derivedFrom: { assetId, transformation }`.

Invariants:

- Unique UUID v4 `id`, valid RFC 6838 `mimeType` token (retained even when not directly accepted by an AI provider — descriptor validity is distinct from AI MIME compatibility), 64-character lowercase hexadecimal `sha256`, positive safe-integer `byteLength`, paired `widthPx`/`heightPx` when known.
- `derivedFrom.assetId` must resolve within the same snapshot (case-insensitive), must not self-reference, and the derivation graph must be strictly acyclic (checked via bounded O(N) iterative walk).
- Raw bytes, Base64 payloads, filesystem paths, storage keys, server URLs, and credentials are strictly excluded.
- Shared validation establishes internal referential integrity only; verifying physical file existence and matching SHA-256 bytes against `.data/` belongs to `PF-04.3` / `PF-04.4`.

## 10. Extraction Status, Unresolved Visuals, & Auxiliary Content

`ExtractionStatusSchema` (`"ready" | "partial" | "unusable"`) and its status truth table remain completely unchanged:

| `status`     | `segments` | `warnings` | `NO_USABLE_TEXT` | `unresolvedVisuals`                                                |
| ------------ | ---------- | ---------- | ---------------- | ------------------------------------------------------------------ |
| `"ready"`    | `>= 1`     | `=== 0`    | Forbidden        | `=== 0` (forbidden)                                                |
| `"partial"`  | `>= 1`     | `>= 1`     | Forbidden        | `>= 0` (each linked to compatible warning)                         |
| `"unusable"` | `=== 0`    | `>= 1`     | Required         | `>= 0` (each linked to compatible warning, never `NO_USABLE_TEXT`) |

- **Unresolved meaningful visuals**: `UnresolvedSourceVisualSchema` records provider-independent reason codes (`VISUAL_PROCESSING_DISABLED`, `EXTERNAL_PROCESSING_UNAUTHORIZED`, `UNSUPPORTED_VISUAL_STRUCTURE`, `UNSUPPORTED_MEDIA_FORMAT`, `UNREADABLE_SOURCE`, `PROVIDER_UNAVAILABLE`, `INVALID_EXTRACTION_RESULT`, `PROCESSING_LIMIT_EXCEEDED`, `OTHER_LIMITATION`), `provenance`, optional `visualAssetIds`, `explanation`, optional `limitations`, and a deterministic `warningIndex` referencing `document.warnings[warningIndex]` with a visual-compatible warning code (`OMITTED_VISUAL_CONTENT`, `UNREADABLE_CONTENT`, `LAYOUT_UNCERTAIN`, `OTHER_LIMITATION`) and matching locator when present.
- **When a limitation requires a canonical warning**:
  - Unresolved meaningful visuals **always** require a compatible canonical warning and prevent `"ready"` status (enforced by schema).
  - Extraction adapters should emit `"partial"` with `UNREADABLE_CONTENT` when source content is genuinely unreadable (for example, unreadable table cells or obscured figure text), `LAYOUT_UNCERTAIN` when reading order is uncertain, or `PROVENANCE_UNAVAILABLE` when reliable locators are lost.
  - Genuinely blank pages, reliably decorative visuals, and features genuinely absent from the original document (such as a bar chart printed without a numerical y-axis scale) are **not** extraction failures and do not automatically require a warning.
- **Auxiliary content**: `SourceAuxiliaryContentSchema` classifies `header`, `footer`, `footnote`, `endnote`, `comment`, `speaker-notes`, and `other` separately from canonical `segments`. Auxiliary-only documents (`segments: []`) remain `"unusable"` and are not generation-eligible. Future modules requiring explicit auxiliary opt-in must specify a separately reviewed extension.

## 11. Deterministic Text Projection (`PF42-D04`)

`projectSourceSegmentText(evidence, options?)` and `projectSourceTableText(table)` are pure, runtime-independent, locale-independent, non-mutating utilities:

- **Native plain text** (`kind: "text"`, `origin: "native"`): Returns `options.nativeSegmentText` verbatim without duplication or header wrappers.
- **AI-recovered text & structured kinds**: Emit a stable header followed by structured body lines, encoding all string values via `JSON.stringify` so delimiters (`|`, `,`), quotes, newlines, and literal strings such as `"[UNREADABLE]"` (`value="[UNREADABLE]"`) can never collide with unquoted structural tokens (`value=<EMPTY>`, `value=<UNREADABLE>`):
  - Line 1: `[SOURCE: NATIVE | KIND: <kind>]` or `[SOURCE: AI | KIND: <kind>]`
  - Optional `[UNCERTAINTY: <level>]` with `- "<note>"` lines
  - Optional `[LIMITATIONS]` with `- "<limitation>"` lines
  - Kind body:
    - AI text: `[TEXT]\n<exact recoveredText>`
    - Table: `[TABLE rows=<R> cols=<C>]`, optional `caption: "..."`, then cells sorted row-major (`row ASC, column ASC`) as `r<row>c<col> span=<rSpan>x<cSpan> role=<role> value=<"..."|<EMPTY>|<UNREADABLE>>`
    - Equation: `[EQUATION approximate=<true|false>]`, followed in fixed order by optional `display: "..."`, `latex (<derivation>): "..."`, `native (<format>): "..."`
    - Figure: `[FIGURE]`, followed in fixed order by optional `caption`, `visible-labels`, `components`, `relationships`, `unreadable-elements`
    - Chart: `[CHART type=<type>]`, followed in fixed order by optional `title`, `x-axis`, `y-axis`, `categories`, `series`, `observed-values` (`exact` vs `approximate ... basis=...`), `trends`
- **Excluded**: Optional `interpretation`, `auxiliaryContent`, `aiProvenance` raw details, private asset storage metadata, and `unresolvedVisuals`.
- **Schema enforcement**: For every enriched segment other than native plain text, `SourceDocumentSchema` verifies `segment.text === projectSourceSegmentText(evidence)` and rejects mismatches (including stripped AI attribution) without silently repairing them.

## 12. Persistence Compatibility & Deferred Responsibilities (`PF42-D06`)

- **Database compatibility**: SQLite remains at schema version `1` (`apps/api/src/infrastructure/database/migrations.ts` unchanged). `SourceDocument` snapshots serialize and deserialize as validated JSON; legacy rows without `ingestion` load unchanged.
- **Snapshot immutability**: `comparableSourceSnapshot()` in `apps/api/src/infrastructure/database/repositories.ts` normalizes only actual UUID identities and references (`id`, `segments[*].id`, `segmentEvidence[*].segmentId`, `visualAssetIds[*]`, `visualAssets[*].id`, `derivedFrom.assetId`, `auxiliaryContent[*].id`, `unresolvedVisuals[*].id`) case-insensitively while preserving case-sensitive source text, LaTeX, structural/shape/relationship IDs, package paths, and array order. Adding `ingestion` to an existing saved legacy snapshot under the same ID is rejected; re-extraction requires fresh UUIDs.
- **Remaining Phase 04–05 responsibilities (`PF-04.3`, `PF-04.4`, Phase 05)**:
  - Concrete `PDF`/`DOCX`/`PPTX` native-first hybrid adapters, canvas rendering, Office ZIP parsing, visual-region detection, live Gemini multimodal extraction, and v2 structured table regression verification.
  - Physical visual-asset storage under `.data/`, SHA-256 byte verification, backend-private staging boundary for `DocumentExtractor`, upload HTTP endpoints, ingestion job runner/persistence, and shared cross-module AI expenditure accounting.
