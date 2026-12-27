# `SourceDocument` Domain Contract (`PF-02.2` + `PF-04.2` Hybrid Ingestion Extension)

> **Status**:
>
> - **Core contract (`PF-02.2`)**: Implemented in `@paperforge/shared` (`PF-02.2-B`) and independently technically accepted (`PF-02.2-C` / `PF-02.2-R1`; individual Module 2–4 owner review remains pending).
> - **Hybrid ingestion extension (`PF-04.2`)**: Implements approved `DEC-002` (4 December 2026) and `PF42-D01`–`PF42-D06` in `PF-04.2-B`, with focused audit corrections applied in `PF-04.2-R1` and `PF-04.2-R2` ([ADR-0009](../architecture/decisions/0009-hybrid-document-ingestion-contracts.md)). **Independent re-verification (`PF-04.2-R2-V`), final technical acceptance, and individual Module 2–4 owner review remain pending.**
> - **Operational boundary**: This contract defines runtime-independent Zod schemas, invariants, pure reference resolution, and deterministic compatibility text projection only — operational `PDF`/`DOCX`/`PPTX` parsers, visual rendering, Gemini multimodal inference, physical visual asset storage, upload HTTP routes, and ingestion UI belong to `PF-04.3`–`PF-04.7` and Phase 05.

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

### 3.2 Hybrid Ingestion Extension Exports (`PF-04.2` — 52 Runtime Exports)

- **Version & Complexity Constants (4)**: `SOURCE_INGESTION_SCHEMA_VERSION` (`1`), `MAX_SOURCE_TABLE_ROWS` (`500`), `MAX_SOURCE_TABLE_COLUMNS` (`100`), `MAX_SOURCE_TABLE_GRID_SLOTS` (`10_000`).
- **Origin, Uncertainty, Extraction Loss & Interpretation (7)**: `SourceExtractionOriginSchema`, `SourceAiExtractionProvenanceSchema`, `SourceUncertaintyLevelSchema`, `SourceEvidenceUncertaintySchema`, `SourceEvidenceExtractionLossReasonSchema`, `SourceEvidenceExtractionLossSchema`, `SourceOptionalInterpretationSchema`.
- **Detailed Provenance (7)**: `SourceNormalizedBoundingBoxSchema`, `SourcePdfProvenanceSchema`, `SourceDocxSectionSchema`, `SourceDocxProvenanceSchema`, `SourcePptxSectionSchema`, `SourcePptxProvenanceSchema`, `SourceDetailedProvenanceSchema`.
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
4. **Disjoint snapshot UUIDs (`OBS-P04-008`)**: Within an enriched snapshot, entity IDs across `document.id`, `segments[*].id`, `visualAssets[*].id`, `auxiliaryContent[*].id`, and `unresolvedVisuals[*].id` must be unique and mutually disjoint under case-insensitive UUID comparison. References (`segmentEvidence[*].segmentId`, `visualAssetIds[*]`, `derivedFrom.assetId`) are target references rather than independent entity declarations and match their intended targets case-insensitively. Legacy snapshots without `ingestion` retain their existing validation behavior unchanged.

## 6. Extraction Origin, AI Provenance, Extraction Loss & Mock Isolation (`PF42-D05`, `OBS-P04-001`, `OBS-P04-002`)

- `SourceExtractionOriginSchema`: `"native" | "ai"`. Legacy snapshots without `ingestion` have no origin metadata (do not invent `"native"`).
- **Native origin (`"native"`)**: Direct document parsing or structural recovery. `aiProvenance` is forbidden. For `kind: "text"`, `recoveredText` is forbidden so canonical `segment.text` remains the sole authoritative verbatim text store without duplication.
- **AI origin (`"ai"`)**: Multimodal visual inference. Requires `aiProvenance` (`{ provider, model, promptVersion?, responseSchemaVersion? }`) and at least one resolved `visualAssetId`. For `kind: "text"`, requires `recoveredText`. Raw provider responses, API credentials, and billing/token fields are rejected by `z.strictObject`.
- **Mock isolation (`PF42-D05`)**: No `"mock"` origin enum value exists. `SourceAiExtractionProvenanceSchema` rejects mock identifiers in `provider` and `model` (matching token-bounded `mock` case-insensitively). Synthetic contract fixtures may model valid `"native"` or `"ai"` shapes strictly for schema testing without claiming real extraction or inference occurred.
- **Four-way distinction for limitations and losses (`OBS-P04-001` / `OBS-P04-002`)**:
  1. **Original-source limitations (`limitations`)**: Properties genuinely absent from or constrained by the original source (e.g., a printed bar chart without a numerical y-axis scale, or a slide diagram without connecting arrows). Do **not** force `"partial"` status.
  2. **Observation uncertainty (`uncertainty`)**: Confidence qualification (`{ level: "low" | "medium" | "high", notes }`). Does **not** automatically force `"partial"` status.
  3. **Approximate values (`isApproximate`, `precision: "approximate"`)**: Qualified visual approximations. Do **not** automatically force `"partial"` status.
  4. **Material extraction loss (`extractionLosses`)**: Explicit `SourceEvidenceExtractionLossSchema` entries `{ reason: "unreadable-content" | "omitted-content" | "layout-loss" | "provenance-loss" | "other", explanation, warningIndex }` (where `warningIndex` is a **zero-based** non-negative integer referencing `SourceDocument.warnings[warningIndex]`). Any segment evidence carrying `extractionLosses` prevents `status: "ready"` (requiring `"partial"` when usable segments exist) and validates warning index range, compatible warning code, and locator agreement when `warning.locator` is present.
- **Producer obligation for free-form prose**: Zod does **not** perform keyword-based natural-language classification on `limitations`. Operational adapters (`PF-04.3`–`PF-04.5`) must explicitly classify material extraction loss (such as a lost native denominator digit or an unreadable equation denominator) into `extractionLosses` alongside a compatible canonical warning so legacy text-only consumers receive `status: "partial"` and the warning through `SourceContext`.
- **Optional interpretation**: `SourceSegmentEvidence.interpretation` (`{ summary, notes? }`) is strictly separated from factual `content`, `uncertainty`, `limitations`, and `extractionLosses`, and is excluded from both default deterministic text projection and `SourceContext`.

## 7. Structured Educational Content Contracts

### 7.1 Structured Tables (`PF42-D03`)

- `SourceTableSchema`: `{ rowCount, columnCount, cells, caption? }`.
- `SourceTableCellSchema`: one-based positive safe integers `{ row, column, rowSpan, columnSpan }`, `role: "header" | "data"`, and discriminated `content`:
  - `{ state: "text", text: non-whitespace string }` (preserves `"20.0"`, `"0"`, `"NA"`, negative numbers, intervals, Unicode, math notation, and significant whitespace verbatim; never converts to JS numbers)
  - `{ state: "empty" }` (blank cells must use `"empty"`, never whitespace-only `"text"`)
  - `{ state: "unreadable" }` (explicitly distinguishes unreadable cells from empty cells and literal text such as `"[UNREADABLE]"`; in `SourceTableSegmentEvidenceSchema`, any `"unreadable"` cell requires at least one `extractionLosses` entry with `reason: "unreadable-content"`, preventing `"ready"` status while allowing one aggregate table warning to describe multiple unreadable cells)
- **Grid & bounded complexity invariants**:
  - Rejects `rowCount > 500`, `columnCount > 100`, `BigInt(rowCount) * BigInt(columnCount) > 10_000`, or `cells.length > 10_000` **before** allocating any grid occupancy buffer.
  - Rejects out-of-bounds anchors, spans extending beyond declared dimensions (checked with `BigInt`), duplicate anchors, overlapping merged spans, incomplete grid coverage (omitted cells are never inferred as empty), and tables containing zero `"text"` cells.
  - Incoming `cells` array order is preserved as stored JSON; deterministic projection always emits cells in canonical row-major `(row ASC, column ASC)` order.

### 7.2 Mathematical Expressions (`OBS-P04-009`)

- `SourceEquationSchema`: `{ displayText?, latex?: { source, derivation: "native" | "inferred" | "normalized" }, nativeRepresentation?: { format: "omml" | "mathml" | "asciimath" | "other", source }, isApproximate? }`.
- Requires at least one meaningful representation (`displayText`, `latex`, or `nativeRepresentation` — no fabricated LaTeX when only native OMML/MathML or partial notation exists).
- **Conservative syntactic/semantic content validation**: Rejects clearly empty or formatting-only mathematical payloads without introducing XML/LaTeX parser dependencies or executing math content:
  - `latex.source`: rejects invisible/whitespace-only strings, empty grouping/delimiters (`$$ \quad $$`, `\[ \textstyle \]`), empty environment wrappers (including `\begin {equation}\end {equation}`), spacing-only lengths such as `\hspace{1em}`, `\left. \right.`, comment-only strings, and recognized formatting-only commands (`\displaystyle`, `\mathrm{}`, `\strut`, etc.), while accepting valid minimal expressions (`x`, `0`, `+`, `=`, `<`, `\pi`, `\le`, `50\%`, `\displaystyle x`).
  - `nativeRepresentation.source`: for `omml` and `mathml`, strips XML comments, processing instructions, and tags and rejects payloads with zero remaining visible text/entity content (rejecting `<m:oMath/>`, `<m:oMath></m:oMath>`, property-only runs, and `<math><mspace/></math>`, while accepting `<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>` and `<math><mo>+</mo></math>`); for `asciimath`/`other`, rejects empty/delimiter-only strings.
  - `displayText`: rejects empty/invisible-only strings, empty math delimiters (`$$ $$`, `\( \)`, `{}`), and recognized formatting-only commands such as `\displaystyle` and `\(\quad\)`.
  - **Adapter responsibility**: Schema validation is conservative and does **not** prove mathematical correctness, balanced LaTeX syntax, or complete OMML/MathML schema conformance; operational adapters (`PF-04.3`–`PF-04.5`) remain responsible for extracting genuine mathematical content and recording `extractionLosses` when an expression is materially unreadable (e.g., an obscured denominator).
- Preserves exact characters (`X` vs `\bar{X}`, `<` vs `<=`, `+/-`, subscripts/superscripts, negative signs, decimal formatting) without solving or normalizing.
- Cross-origin rules: `"native"` evidence forbids `latex.derivation === "inferred"`; `"ai"` evidence forbids `latex.derivation === "native"` and `nativeRepresentation`.

### 7.3 Figure & Diagram Observations

- `SourceFigureObservationSchema`: `{ caption?, visibleLabels, components, relationships, unreadableElements? }`.
- Enforces unique local `component.id` values within the observation, valid `fromComponentId`/`toComponentId` resolution against local components, explicit `direction: "directed" | "undirected" | "unknown"`, and at least one observable fact.
- **Original absence vs. extraction unreadability (`OBS-P04-002`)**:
  - `unreadableElements` is reserved strictly for elements present in the source visual that could not be reliably read during extraction (such as a blurred arrow label). Declaring `unreadableElements` on `SourceFigureSegmentEvidenceSchema` requires at least one `extractionLosses` entry with `reason: "unreadable-content"` and therefore prevents `"ready"` status.
  - Features genuinely absent from the original source diagram (such as a slide showing force labels without connecting arrows) are recorded with `relationships: []`, `limitations`, and `uncertainty` — **not** `unreadableElements` — and may legitimately remain `"ready"`.

### 7.4 Chart Observations

- `SourceChartObservationSchema`: `{ chartType, title?, xAxis?, yAxis?, categories?, seriesLabels?, observedValues, trends? }`.
- `xAxis` and `yAxis` are optional and carry `scaleAvailable: boolean` (so charts genuinely lacking an original numerical y-axis scale are represented honestly without fabricating scores or fake extraction warnings and may remain `"ready"`).
- `SourceChartDataPointSchema` discriminates `precision: "exact"` (`valueText`, optional `unit`) from `precision: "approximate"` (`estimate`, required `basis` qualification).

## 8. Detailed Source Provenance & Format Consistency (`OBS-P04-006`)

Preserves `SourceLocatorSchema` unchanged while adding format-discriminated `SourceDetailedProvenanceSchema`:

| Format   | `granularity` values                          | Key Fields & Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"pdf"`  | `"page" \| "region"`                          | `pageNumber >= 1`. `"page"` forbids `bounds` and `regionId`; `"region"` requires `bounds` (optional `regionId`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `"docx"` | `"structural-element"`                        | `section` (`body \| header \| footer \| footnote \| endnote \| comment \| textbox \| other`), `elementId`, optional `paragraphNumber`, `structuralOrder`, `sourcePart`, `relationshipId`. Physical page numbers and `bounds` forbidden. `paragraphNumber` represents a reliable 1-based top-level `body` paragraph index only and is forbidden outside `section: "body"`. Canonical `segmentEvidence` is restricted to `section: "body"` — auxiliary parts (`header`, `footer`, `footnote`, `endnote`, `comment`) and conservatively excluded floating `textbox` / `other` content belong in `auxiliaryContent` or `unresolvedVisuals`. Recognizable OOXML `sourcePart` contradictions (`word/header*.xml`, `footer*.xml`, `footnotes.xml`, `endnotes.xml`, `comments.xml`, `document.xml`) are rejected. |
| `"pptx"` | `"slide" \| "region" \| "structural-element"` | `slideNumber >= 1` (actual presentation sequence, never derived from `slideN.xml`), required `section: "slide" \| "speaker-notes"` (`SourcePptxSectionSchema`). `"slide"` forbids `bounds`/`shapeId`/`shapeName`; `"structural-element"` requires `shapeId` and forbids `bounds`; `"region"` requires `bounds`. Canonical `segmentEvidence` requires `section: "slide"` (ordinary PPTX slide text boxes remain permitted); `section: "speaker-notes"` belongs in `auxiliaryContent` (`kind: "speaker-notes"`). Recognizable `sourcePart` contradictions (`ppt/notesSlides/*.xml` vs `"slide"`; `ppt/slides/*.xml` vs `"speaker-notes"`) are rejected.                                                                                                                                                     |

- **Normalized coordinates**: Finite numbers satisfying `0 <= x0 < x1 <= 1` and `0 <= y0 < y1 <= 1` with top-left displayed-page/slide origin.
- **Auxiliary record consistency**: `SourceAuxiliaryContentSchema` rejects explicit `kind` vs. `provenance` contradictions (PPTX `section: "speaker-notes"` <-> `kind: "speaker-notes"`; PDF and DOCX reject `kind: "speaker-notes"`; DOCX aligns `header`/`footer`/`footnote`/`endnote`/`comment` sections with their matching auxiliary kind; DOCX floating `textbox` uses `kind: "other"` or `unresolvedVisuals`).
- **Cross-field agreement**: Every detailed provenance in `segmentEvidence`, `visualAssets`, `auxiliaryContent`, and `unresolvedVisuals` must match `document.format`. Whenever both a canonical `SourceLocator` and a detailed provenance supply comparable location data (PDF page, PPTX slide, or DOCX body paragraph), they must agree exactly. When detailed DOCX body evidence omits its paragraph number, comparisons with referenced assets and extraction-loss warnings use the canonical segment paragraph if available. The stored provenance retains the omission.
- **Adapter classification responsibility**: Source-part path heuristics catch obvious contradictions only and cannot classify every valid OOXML package. Operational DOCX and PPTX adapters (`PF-04.5`) must resolve actual OPC package relationships, assign truthful `section` values, isolate PPTX speaker notes and floating DOCX text boxes whose reading order is uncertain, and verify provenance against actual source bytes.

For Word body paragraphs, the first text span of a heading has an `elementId` ending in `/heading`. A paragraph with inline math can produce `docx:body/p[2]/text[1]/heading`, then a math element and `docx:body/p[2]/text[2]`. Only the first text span carries this marker. Earlier snapshots may have no marker.

## 9. Visual Asset Descriptors & Source-Location Consistency (`OBS-P04-003`)

`SourceVisualAssetSchema` is a discriminated union on `kind`:

- `"embedded-original"`: Original embedded media extracted from the source package/stream. Forbids `derivedFrom`.
- `"rendered-page"`: Full PDF page or PPTX slide rendered directly from the source document (a source-derived visual rendering, not original embedded image bytes). Forbids `derivedFrom`; requires PDF `"page"` or PPTX `"slide"` provenance.
- `"rendered-region"`: Rendered PDF/PPTX region (directly rendered or optionally cropped via `derivedFrom`). Requires PDF or PPTX `"region"` provenance.
- `"derived-image"`: Transformed image (e.g., EMF-to-PNG conversion, rotation, upscaling). Requires `derivedFrom: { assetId, transformation }`.

Invariants:

- Unique UUID v4 `id`, valid RFC 6838 `mimeType` token (retained even when not directly accepted by an AI provider — descriptor validity is distinct from AI MIME compatibility), 64-character lowercase hexadecimal `sha256`, positive safe-integer `byteLength`, paired `widthPx`/`heightPx` when known.
- `derivedFrom.assetId` must resolve within the same snapshot (case-insensitive), must not self-reference, and the derivation graph must be strictly acyclic (checked via bounded O(N) iterative walk).
- **Source-location consistency policy (`OBS-P04-003`)** enforced across `derivedFrom` parent edges, `segmentEvidence[*].visualAssetIds`, `auxiliaryContent[*].visualAssetIds`, and `unresolvedVisuals[*].visualAssetIds` in O(N) iterative time without quadratic per-evidence ancestor re-walks:
  - **PDF**: Must share physical `pageNumber` across direct references and derivation edges. Coarse-to-fine (`page` <-> `region`) and overlapping same-page regions remain valid; completely disjoint normalized displayed-page `bounds` on the same page are rejected (exact box equality is never required).
  - **PPTX**: Must share presentation `slideNumber` and `section` (`"slide"` vs. `"speaker-notes"`) across direct references and derivation edges. Coarse-to-fine (`slide` / `structural-element` <-> `region`) and overlapping same-slide regions remain valid; completely disjoint displayed-slide `bounds` are rejected.
  - **DOCX**: Must share document `section` across direct references and derivation edges. Where reliable `paragraphNumber` values are present (directly or propagated iteratively through a derivation chain in O(N)), conflicting body paragraph numbers are rejected while legitimate parent-paragraph to child-image references lacking `paragraphNumber` (without inventing paragraph numbers) remain permitted.
  - Cross-page or cross-slide visual composition is unsupported in V1 and rejected rather than inferred.
- Raw bytes, Base64 payloads, filesystem paths, storage keys, server URLs, and credentials are strictly excluded.
- Shared validation establishes internal referential and location consistency only; proving that assets match actual source bytes, physical file existence, and SHA-256 digests under `.data/` belongs to `PF-04.3`–`PF-04.5`.

## 10. Extraction Status, Extraction Losses, Unresolved Visuals, & Auxiliary Content

`ExtractionStatusSchema` (`"ready" | "partial" | "unusable"`) and its status truth table remain completely unchanged:

| `status`     | `segments` | `warnings` | `NO_USABLE_TEXT` | `unresolvedVisuals` & `extractionLosses`                                                                    |
| ------------ | ---------- | ---------- | ---------------- | ----------------------------------------------------------------------------------------------------------- |
| `"ready"`    | `>= 1`     | `=== 0`    | Forbidden        | `unresolvedVisuals === 0` and zero `extractionLosses` across `segmentEvidence`                              |
| `"partial"`  | `>= 1`     | `>= 1`     | Forbidden        | `>= 0` (each unresolved visual and extraction loss linked via zero-based `warningIndex`)                    |
| `"unusable"` | `=== 0`    | `>= 1`     | Required         | `segmentEvidence === []`; `unresolvedVisuals >= 0` (each linked to compatible non-`NO_USABLE_TEXT` warning) |

- **Zero-based `warningIndex` & compatible warning codes**:
  - `extractionLosses[*].warningIndex` (zero-based index into `SourceDocument.warnings`) enforces:
    - `"unreadable-content"` -> `UNREADABLE_CONTENT`
    - `"omitted-content"` -> `OMITTED_VISUAL_CONTENT | OTHER_LIMITATION`
    - `"layout-loss"` -> `LAYOUT_UNCERTAIN`
    - `"provenance-loss"` -> `PROVENANCE_UNAVAILABLE`
    - `"other"` -> `OTHER_LIMITATION`
  - `unresolvedVisuals[*].warningIndex` (zero-based) requires `OMITTED_VISUAL_CONTENT | UNREADABLE_CONTENT | LAYOUT_UNCERTAIN | OTHER_LIMITATION` (never `NO_USABLE_TEXT`).
  - Whenever `warnings[warningIndex].locator` is present, it must agree with the record's detailed provenance. A locatorless warning may represent a document-wide limitation.
  - **Semantic aggregation**: Multiple extraction-loss records (e.g., several unreadable cells in one table or multiple losses on one page) or unresolved visual records may reference a single shared `warningIndex` when that warning genuinely describes an aggregate limitation. Truthful semantic aggregation is a producer obligation; Zod does not inspect arbitrary warning prose with keyword matching.
- **Unresolved meaningful visuals**: `UnresolvedSourceVisualSchema` records provider-independent reason codes (`VISUAL_PROCESSING_DISABLED`, `EXTERNAL_PROCESSING_UNAUTHORIZED`, `UNSUPPORTED_VISUAL_STRUCTURE`, `UNSUPPORTED_MEDIA_FORMAT`, `UNREADABLE_SOURCE`, `PROVIDER_UNAVAILABLE`, `INVALID_EXTRACTION_RESULT`, `PROCESSING_LIMIT_EXCEEDED`, `OTHER_LIMITATION`), `provenance`, optional `visualAssetIds`, `explanation`, optional `limitations`, and zero-based `warningIndex`.
- **Auxiliary content**: `SourceAuxiliaryContentSchema` classifies `header`, `footer`, `footnote`, `endnote`, `comment`, `speaker-notes`, `handwriting`, and `other` (including conservatively classified DOCX floating text boxes) separately from canonical `segments`. `handwriting` holds what a visual reader found written by hand on a page or image. It adds no warning or extraction loss. Auxiliary-only documents (`segments: []`) remain `"unusable"` and are not generation-eligible. Future modules requiring explicit auxiliary opt-in must specify a separately reviewed extension.

### Visual reading outcomes

Read `ingestion.unresolvedVisuals` by occurrence. The v1 enum has no separate advisory code. The producer defines `NO_READING_NEEDED_PREFIX`, `PARTIALLY_READ_PREFIX`, `DOCX_HEADING_SUFFIX` and the lost-table endings in [source-markers.ts](../../apps/api/src/services/documents/source-markers.ts). Match the two explanation prefixes exactly at the start of the field. Never infer an outcome from provider prose in `limitations`.

| Outcome            | How to recognize it                                                                                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading was off    | `VISUAL_PROCESSING_DISABLED`. Missing consent uses `EXTERNAL_PROCESSING_UNAUTHORIZED`.                                                                                                                                 |
| Skipped by a limit | `PROCESSING_LIMIT_EXCEEDED`. The explanation or limitations identify time, size, count or spending limits. No time to start differs from an in-flight timeout.                                                         |
| Provider failure   | `PROVIDER_UNAVAILABLE` covers a dispatched timeout, provider failure or a stop after a provider rejection. The explanation identifies skipped requests. `INVALID_EXTRACTION_RESULT` indicates a rejected answer.       |
| Partially read     | The explanation starts with `Partially read.` and evidence survived. Keep the loss-specific reason code, including `UNREADABLE_SOURCE`, `UNSUPPORTED_VISUAL_STRUCTURE` or `OTHER_LIMITATION`.                          |
| Benign omission    | Only `OTHER_LIMITATION` with an explanation starting with `No reading needed.` identifies blank, decorative, duplicate or handwriting-only material. Treat this as a note. Other unresolved records remain gaps.       |
| Read               | A usable observation with no outstanding loss leaves no unresolved record. Evidence retains advisory details such as absent axis labels or unverified placement. An empty observation alone never establishes success. |

Progress counts processed targets once, including calls that failed. Retries do not increase the total. Unattempted targets remain in the total. Saved evidence follows the original document order even if calls finish out of order. Repeated text within an observation retains its order and multiplicity. A full page or separate box readings can reorder matching native PDF lines while keeping their IDs and provenance. A matching equation takes the position of its text in the reading. Consecutive numeric answers stay in passages even when a choice equals the page number.

On every PDF page with reported handwriting, matching native text triggers **Needs check** and a warning that some handwriting may remain. The API keeps print on digital pages and under transparent ink, and excludes the text layer on marked scans. On marked mixed pages, it removes native lines that copy whole handwritten entries. It always flags marked mixed pages and pages with transparent ink for review. It checks each visual reading for [duplicate handwriting](../architecture/decisions/0009-hybrid-document-ingestion-contracts.md#amendment-handwriting-24-december-2026). Ambiguous matches require review before generation.

### Word tables

A Word table that holds another table is page layout. Its cells are read as ordinary paragraphs, row by row, and each inner table becomes its own segment. If a current row has an enabled header flag, the outer table stays a table and its inner tables follow it. The reader skips tracked deletions, including deleted rows and cells. It reports omitted blocks and symbols in paragraphs and flattened tables. It reads up to five table levels and 64 nested wrappers and reports any content it skips beyond those limits.

`elementId` records the path, such as `docx:body/tbl[2]/tr[1]/tc[3]/tbl[1]`. Paragraphs inside a table have no `paragraphNumber` or locator, because that number counts top-level body paragraphs.

The `tables` readiness reason counts a table once if it has an `unreadable` cell, lost content in its text fallback or a merged continuation cell, or was nested too deeply. [Older saved cells](../architecture/decisions/0012-source-understanding.md) with an ambiguous whitespace warning get a note. A blank table, an uneven table whose text survived, and AI cells reported as missing do not count.

## 11. Deterministic Text Projection & Framing Trust Boundary (`PF42-D04`, `OBS-P04-005`)

`projectSourceSegmentText(evidence, options?)` and `projectSourceTableText(table)` are pure, runtime-independent, locale-independent, non-mutating utilities:

- **Native plain text** (`kind: "text"`, `origin: "native"`): Returns `options.nativeSegmentText` verbatim without duplication, escaping, rewriting, or header wrappers — even when source text contains marker-like strings.
- **AI-recovered text & structured kinds**: Emit a stable header followed by structured body lines, encoding all string values via `JSON.stringify` so delimiters (`|`, `,`), quotes, newlines, and literal strings such as `"[UNREADABLE]"` (`value="[UNREADABLE]"`) can never collide with unquoted structural tokens (`value=<EMPTY>`, `value=<UNREADABLE>`):
  - Line 1: `[SOURCE: NATIVE | KIND: <kind>]` or `[SOURCE: AI | KIND: <kind>]`
  - Optional `[UNCERTAINTY: <level>]` with `- "<note>"` lines
  - Optional `[LIMITATIONS]` with `- "<limitation>"` lines
  - Optional `[EXTRACTION-LOSS]` with `- reason=<reason> explanation="<explanation>"` lines
  - Kind body:
    - AI text: `[TEXT]\n<exact recoveredText>`
    - Table: `[TABLE rows=<R> cols=<C>]`, optional `caption: "..."`, then cells sorted row-major (`row ASC, column ASC`) as `r<row>c<col> span=<rSpan>x<cSpan> role=<role> value=<"..."|<EMPTY>|<UNREADABLE>>`
    - Equation: `[EQUATION approximate=<true|false>]`, followed in fixed order by optional `display: "..."`, `latex (<derivation>): "..."`, `native (<format>): "..."`
    - Figure: `[FIGURE]`, followed in fixed order by optional `caption`, `visible-labels`, `components`, `relationships`, `unreadable-elements`
    - Chart: `[CHART type=<type>]`, followed in fixed order by optional `title`, `x-axis`, `y-axis`, `categories`, `series`, `observed-values` (`exact` vs `approximate ... basis=...`), `trends`
- **Framing & trust boundary (`OBS-P04-005`)**:
  - Compatibility text in `segment.text` is **educational content** for legacy text-only consumers — it is **not** an authenticated metadata transport.
  - Trusted extraction `origin`, `uncertainty`, `extractionLosses`, and `provenance` come exclusively from validated structured fields on `SourceSegmentEvidence` (exposed through `SourceContext.sources[*].structuredContext`).
  - In AI-recovered text projections, `[TEXT]` marks the beginning of the opaque recovered-text body; any marker-like strings inside that body (e.g., `[TEXT]`, `[UNCERTAINTY: high]`, `[SOURCE: NATIVE | KIND: text]`) remain untrusted source content and must never be recursively interpreted as application control metadata.
  - Phase 05 generation services and prompt builders must use validated structured metadata rather than parsing `segment.text` whenever extraction attribution affects generation policy.
- **Excluded**: Optional `interpretation`, `auxiliaryContent`, `aiProvenance` raw details, private asset storage metadata, and `unresolvedVisuals`.
- **Schema enforcement**: For every enriched segment other than native plain text, `SourceDocumentSchema` verifies `segment.text === projectSourceSegmentText(evidence)` and rejects mismatches (including stripped AI attribution) without silently repairing them.

## 12. Persistence Compatibility & Deferred Responsibilities (`PF42-D06`)

- **Database compatibility**. The ingestion extension originally required no change to SQLite v1. SQLite v16 stores derived data separately. Legacy rows without `ingestion` still load unchanged.
- **Snapshot immutability**: `comparableSourceSnapshot()` in `apps/api/src/infrastructure/database/repositories.ts` normalizes only actual UUID identities and references (`id`, `segments[*].id`, `segmentEvidence[*].segmentId`, `visualAssetIds[*]`, `visualAssets[*].id`, `derivedFrom.assetId`, `auxiliaryContent[*].id`, `unresolvedVisuals[*].id`) case-insensitively while preserving case-sensitive source text, LaTeX, `extractionLosses` explanations, structural/shape/relationship IDs, `section` labels, package paths, and array order. Adding `ingestion` to an existing saved legacy snapshot under the same ID is rejected; re-extraction requires fresh UUIDs.
- **Remaining Phase 04–05 responsibilities (`PF-04.3`–`PF-04.7` & Phase 05)**:
  - `PF-04.3` (Native PDF ingestion vertical slice), `PF-04.4` (Visual extraction and asset persistence under `.data/` with SHA-256 verification and backend-private staging boundary, including the operational Gemini v2 structured-table regression for hybrid PDF acceptance), `PF-04.5` (DOCX and PPTX adapters with OPC relationship classification and Office table mapping and fidelity checks), `PF-04.6` (Educator-facing ingestion UI), `PF-04.7` (Integration and independent acceptance), and Phase 05 shared AI-provider / expenditure ledger implementation.

## 13. Source Library responses

`GET /api/v1/sources` rows and `GET /api/v1/sources/:sourceId` responses accept two optional fields. The detail response also accepts `overview`. All three schemas and their inferred types are public exports of `@paperforge/shared`.

| Field            | Schema                       | Meaning                                                                                                                                                                                                                                                                          |
| ---------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `readiness`      | `SourceReadinessSchema`      | `state` and grouped `reasons`. Each reason carries a code, a sentence, and severity `gap` or `note`. An optional location contains a unit and one-based page, slide, or paragraph numbers.                                                                                       |
| `contentSummary` | `SourceContentSummarySchema` | `unit` and `count`. For PDF and PPTX the highest recorded position includes warnings and visual locations. Trailing blank pages or slides without records cannot be counted. The field is absent if no position is known. DOCX counts sections, including introductory material. |
| `overview`       | `SourceOverviewSchema`       | `origin` is `structural` or `ai`. The overview includes a summary, topics, and ordered sections. Each section has a title, key concepts, character count, contributing segment IDs, an optional summary, and an optional inclusive location range.                               |

Extraction `status` retains its original meaning. A source is `unusable` when no passage remains after filtering boilerplate. Otherwise a known gap yields `needs-check`. Gaps include unread pages or slides, failed visual reading, material loss of text, and tables with lost content. A located `UNREADABLE_CONTENT` warning is a gap when that page or slide has no usable evidence. A `ready` source can have notes about skipped images, handwriting that was left out, or uncertain details from partial reading that retained usable evidence. The list sets `generationEligible` for both states with passages.

With visual reading off, an image-only first or last page still requires review unless the rendered page is blank or only verified repeating decorations were found. A PowerPoint picture in an explicit title placeholder on the first or last slide gets the same exception. Position alone does not excuse unread material.

For exam papers the builder checks up to twelve opening lines for a course code and title or a paper title before falling back to an institution or session banner. On PDF pages without usable native text, it looks for short titles near the top of recovered text. After a scanned exam's opening page, only explicit part, section, or question headings can start a section from recovered text. Section titles are capped at 120 characters and cut at a word boundary where possible. The full heading remains in the passage text.

The builder counts replacement and private-use characters among non-whitespace characters at each location. Three or more damaged characters trigger a gap at 1% loss. One or two trigger it at 5%. The compatible PDF reader uses the same threshold to request full-page recovery. Recovery must match every readable character in place after whitespace and Unicode normalization. A wrapped line needs at least 12 readable characters to match part of a longer recovered line. Older snapshots can report disabled reading for a processing limit. A page with usable text receives a note in that case.

The API groups a page, slide, or Word heading block into passages of up to 1,500 UTF-16 units and 24 contributing IDs. A long item can span several passages with the same ID. Each passage records its kinds, origin, and available location range. Structured observations and recovered lines supply compact text. Auxiliary content and interpretations stay out. A recovered line that repeats a local native line adds no second copy.

`sources.rankPassages(sourceIds, query)` returns owned matches in ascending BM25 score order, with source ID and passage ordinal as tie breakers. It treats up to 32 distinct topic words in the first 2,048 characters as literal alternatives, skipping common English and Malay function words. A blank query lists selected passages in source ID and ordinal order. A nonblank query with no topic words yields no matches. Only the source supports citations. [ADR-0012](../architecture/decisions/0012-source-understanding.md) describes how the index and overview change.
