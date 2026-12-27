# ADR-0009: Approved Hybrid Document Ingestion Scope (`DEC-002`) and Shared Ingestion Contracts (`PF-04.2`)

## Status

- **`DEC-002` architectural scope**: Approved on 4 December 2026 (supersedes the initial native-text-only ingestion restriction in [ADR-0005](./0005-document-ingestion-scope.md) while preserving the single shared `SourceDocument` ingestion pipeline boundary).
- **`PF-04.2` implementation-level design decisions (`PF42-D01`–`PF42-D06`)**: Approved; implemented in `PF-04.2-B` with targeted corrections in `PF-04.2-R1` and `PF-04.2-R2` following independent review. **Independent re-verification (`PF-04.2-R2-V`), final technical acceptance, and individual Module 2–4 owner review remain pending.**
- **Handwriting amendment**: Approved by the project owner of this work (@kyzer1023) on 24 December 2026. Review by the other module owners is still pending. See [Amendment: handwriting](#amendment-handwriting-24-december-2026).

## Context

[ADR-0005](./0005-document-ingestion-scope.md) established a single shared `SourceDocument` boundary for `PDF`, `DOCX`, and `PPTX` inputs and initially deferred visual recovery, tables, equations, diagrams, and charts to avoid schedule risk. Subsequent Phase 04 ingestion research (`PF-04.1`) demonstrated that real-world educational course materials routinely depend on structured tables, mathematical notation, diagrams, charts, and visually rendered content that text-only extraction either drops or linearizes ambiguously.

Before implementing operational extraction adapters (`PF-04.3` / `PF-04.4`), PaperForge needs backward-compatible shared domain contracts in `@paperforge/shared` and aligned backend resolver/persistence boundaries so Modules 1–4 can continue operating on legacy snapshots while safely consuming enriched hybrid-ingestion snapshots once operational extractors land.

## Decision

### 1. Approved `DEC-002` Ingestion Scope

PaperForge adopts **native-first hybrid ingestion** for `PDF`, `DOCX`, and `PPTX` educational materials through the existing single shared `SourceDocument` boundary:

- Native document parsing and structural recovery remain the primary extraction path wherever reliable native content is available.
- Multimodal visual recovery and observation are authorized for visual content (visually rendered text, tables, mathematical expressions, figures/diagrams, and charts) with explicit origin attribution, uncertainty, and unresolved-content reporting.
- Existing `SourceDocument`, `SourceSegment`, `SourceLocator`, `SourceReference`, `ExtractionStatus` (`"ready" | "partial" | "unusable"`), `ExtractionWarning`, and `sourceReferenceResolves()` semantics remain preserved unchanged.

### 2. Approved `PF-04.2` Design Decisions (`PF42-D01`–`PF42-D06`)

1. **`PF42-D01` — Optional versioned `SourceDocument.ingestion` extension**:
   - Extend `SourceDocumentSchema` with a single optional `ingestion?: SourceIngestionDetails` object pinned to `version: 1` (`segmentEvidence`, `visualAssets`, `auxiliaryContent`, `unresolvedVisuals`).
   - Existing `SourceSegment`, `SourceLocator`, and `SourceReference` shapes remain unchanged with zero added fields.
   - Legacy snapshots without `ingestion` remain valid verbatim without synthetic defaults or backfilled `"native"` classifications.
2. **`PF42-D02` — Exactly one evidence record per canonical segment in enriched snapshots**:
   - In enriched documents, `ingestion.segmentEvidence` has a strict 1:1 correspondence with `segments` using case-insensitive UUID comparison and strictly matches canonical `segments` array order so evidence cannot establish a second conflicting reading order.
   - Visual assets, auxiliary records, and unresolved visuals may exist without readable segments (for example, an `"unusable"` asset-only scan).
3. **`PF42-D03` — One-based table-cell anchors, spans, and explicit cell-content states**:
   - `SourceTableSchema` uses one-based positive safe integers (`row`, `column`, `rowSpan`, `columnSpan`), explicit cell roles (`"header" | "data"`), and discriminated content states (`{ state: "text", text }`, `{ state: "empty" }`, `{ state: "unreadable" }`).
   - Exact cell strings (such as `"20.0"`, `"0"`, `"NA"`, negative numbers, intervals, Unicode, math notation, and significant whitespace) are preserved without numeric coercion.
   - Enforces complete, non-overlapping grid coverage under bounded contract limits (`MAX_SOURCE_TABLE_ROWS = 500`, `MAX_SOURCE_TABLE_COLUMNS = 100`, `MAX_SOURCE_TABLE_GRID_SLOTS = 10_000`) to prevent unbounded memory allocation on adversarial dimensions.
4. **`PF42-D04` — Deterministic attributed text projection and selected structured context**:
   - Pure, locale-independent utilities (`projectSourceSegmentText`, `projectSourceTableText`) produce deterministic compatibility text with explicit origin (`NATIVE` vs `AI`), uncertainty, limitations, canonical row-major table cell ordering, and unambiguous JSON string-literal encoding distinguishing literal text like `"[UNREADABLE]"` from `<UNREADABLE>` / `<EMPTY>` states.
   - Ordinary native plain text remains stored solely in canonical `segment.text` without duplication; AI-recovered text and all structured kinds (`table`, `equation`, `figure`, `chart`) must match their deterministic projection in `segment.text`.
   - `resolveSourceContext()` in `@paperforge/api` keeps legacy outputs completely unchanged (no `structuredContext` property) and projects an optional `structuredContext` for enriched sources containing only selected segment evidence (with optional `interpretation` stripped at type and runtime levels) and directly referenced assets plus ancestor original/derived lineage (excluding unrelated assets, unreferenced sibling derived assets, auxiliary content, and unresolved visual records).
5. **`PF42-D05` — Mock-derived observations excluded from genuine canonical source evidence**:
   - `SourceExtractionOriginSchema` permits only `"native" | "ai"` (no `"mock"` origin enum value).
   - `SourceAiExtractionProvenanceSchema` rejects mock provider/model identifiers and strictly excludes credentials, raw provider payloads, and billing state.
   - Synthetic contract fixtures may model valid `"native"` or `"ai"` shapes for schema testing without claiming actual extraction or inference occurred.
6. **`PF42-D06` — Existing database schema version retained; enriched JSON persistence and immutable comparison extended**:
   - SQLite remains at `PRAGMA user_version = 1` with zero schema migrations in `PF-04.2`.
   - `source_documents` continues storing validated `SourceDocument` JSON snapshots.
   - `comparableSourceSnapshot()` normalizes only actual UUID identities and references (including all new ingestion UUIDs) case-insensitively while preserving case-sensitive source text, LaTeX, structural/shape/relationship IDs, package paths, and array order.
   - Historical legacy rows remain readable without rewriting; attempting to add `ingestion` to a previously saved legacy snapshot under the same document ID is rejected (re-extraction requires fresh UUIDs).

## Compatibility & Synchronization Rules

- **Backward compatibility (updated reader, legacy snapshot)**: Updated `@paperforge/shared` accepts all previously valid Phase 02/03 snapshots unchanged and preserves legacy `resolveSourceContext` output shapes.
- **Forward incompatibility (older strict reader, enriched snapshot)**: Because Phase 02 `SourceDocumentSchema` uses `z.strictObject`, older package revisions reject newly enriched snapshots containing `ingestion`. All four teammates must synchronize on the same updated `@paperforge/shared` revision before exchanging enriched snapshots.
- **Focused `PF-04.2-R1` V1 contract hardening (retaining `version: 1`)**:
  - Explicit `extractionLosses` (`reason`, `explanation`, zero-based `warningIndex`) linked to compatible canonical warnings, forbidding `"ready"` status on material extraction loss while preserving original-source absence, uncertainty, and approximation as `"ready"`-eligible (`OBS-P04-001`, `OBS-P04-002`).
  - O(N) source-location compatibility validation across PDF pages/bounds, PPTX slides/sections/bounds, and DOCX sections/body paragraphs for direct asset references and `derivedFrom` chains (`OBS-P04-003`).
  - Documented framing trust boundary keeping native text verbatim and requiring structured metadata rather than text parsing for trusted origin/uncertainty attribution (`OBS-P04-005`).
  - Explicit PPTX `section: "slide" | "speaker-notes"` with recognizable OOXML part-path checks, auxiliary `kind`/provenance consistency, and conservative exclusion of DOCX floating `textbox` from canonical evidence (`OBS-P04-006`).
  - Enriched disjoint UUID identity enforcement across `document.id`, `segments`, `visualAssets`, `auxiliaryContent`, and `unresolvedVisuals` (`OBS-P04-008`).
  - Conservative syntactic/semantic math validation rejecting empty/formatting-only LaTeX, OMML, MathML, AsciiMath, and displayText (`OBS-P04-009`).

## Amendment: Handwriting (24 December 2026)

A scanned test that was already marked holds print, student answers and a marker's notes. Reading them all as one text let a wrong answer pass as teaching content, and let one student's work reach new material.

- `SourceAuxiliaryContentKindSchema` gains `"handwriting"`. The ingestion version stays `1`, and there is no new export or SQLite migration.
- Visual reading returns handwriting in its own field, `handwrittenText`. Both the Gemini and OpenAI-compatible readers use the same field and rules. The API saves one auxiliary record per page or image, with AI provenance and the visual asset it came from.
- Auxiliary content never becomes a segment. Only pages with reported handwriting use the PDF worker's text classification. An unmarked page keeps its text even if visual reading fails. The usual checks for missing content still apply.
- The PDF worker measures the combined area of images inside the displayed page, counting overlaps once. A scan has at least 60% coverage and all native text is invisible or covered by later opaque images. A digital page has less than 10% coverage and all its text is visible.
- An annotated page would be digital without the transparent images painted after its text. At least half the pixels in such an image are fully clear. This is how tablet apps save ink over a typed page. A page stays mixed if an opaque image covers any text, or if its other images reach 10% of the page, because the text could have been read from a scan. It also stays mixed if solid ink in the transparent images hides at least half of any text block, because hidden text could be an OCR copy of an answer. Strokes, ticks and highlighter leave the text visible. Ink placed at a slant, or text without a known position, counts as hidden. The worker does not check whether a clipping path hides text. All remaining pages are mixed too.
- On every marked page, the API compares native lines with the reported handwriting. Any match triggers **Needs check** and warns that some handwriting may remain. Digital and annotated pages keep all native print, including text copied by hand. Scans use the visual reading alone. Annotated and mixed pages always require review.
- A mixed page drops native lines only when they equal one or more whole handwritten entries, even if the lines wrap at different words. The matched text must have at least five letters and digits. A line that matches part of an entry stays, and so does a single line that joins several entries. A note such as "beside Total" or a call written on two lines cannot remove the printed text it refers to. The cost is that a partial copy of an answer can stay on a mixed page.
- Each response covers one page or crop. Within it the API compares letters and digits without regard to case, punctuation, spacing or line breaks. It omits lines, cells and labels made up of handwriting while keeping unrelated table and chart data. A longer printed line that only mentions a handwritten word or phrase stays. Matches shorter than five characters stay in the reading. Either kind of overlap triggers **Needs check** because the reader gives no finer positions within the image. Other crops retain their own print.
- Both checks also omit a copy of handwriting after `Margin`, `Margin note`, `Handwritten`, `Handwriting` or `Annotation` followed by `:` or `：`. Label matching ignores case. Generic labels such as `Topic` and `Note` stay with their printed text and trigger **Needs check** when the text overlaps handwriting.
- A clear separation earns a note. A doubtful reading warns that some handwriting may remain. A page with only handwriting needs no reading. A source with only handwriting is `unusable`. The API depends on the reader identifying handwriting and cannot detect every transcription error.
- There is no way to include handwriting yet. That needs a separate decision.

Snapshots saved before this change load unchanged. They keep any handwriting that was read as text until the file is uploaded again. An older `@paperforge/shared` rejects a snapshot that contains the new kind, as described under [Compatibility](#compatibility--synchronization-rules).

The added wire field is one flat list of strings. The provider schema still omits `maxItems` (`PF-04.4-C-R3`), and local validation still enforces the limits.

## Amendment: Echoes and order warnings (26 December 2026)

Issue #117 changes how new PDF uploads are normalized. The contract, the ingestion version and saved snapshots stay the same.

- A recovered table and the plain text from the same image can hold the same lines. Each table row accounts for one of those lines, and further copies stay. Native segments are never removed or edited for this, so their IDs and citations stay valid.
- A page has at most one reading-order warning. Visual reading clears the native warning only when it confirms the order of the lines in doubt. See [normalization rules](../../development/pdf-ingestion.md#orchestration-and-evidence-normalization).
- Removing a warning shifts the later ones. Every `warningIndex` in `extractionLosses` and `unresolvedVisuals` is remapped before validation. A warning that a loss or an unresolved visual refers to is not removed unless another order warning on that page takes its place.

## Explicit Exclusions & Remaining Phase 04 Responsibilities

`PF-04.2` implements contracts, projection utilities, `SourceContext` selection, and persistence comparison only. The following belong to the approved subsequent Phase 04 sequence (`PF-04.3`–`PF-04.7`) and Phase 05:

- **`PF-04.3` — Native PDF ingestion vertical slice**: Operational native PDF extraction adapter, upload vertical slice, and runtime validation against `SourceDocumentSchema`.
- **`PF-04.4` — Visual extraction and asset persistence**: Visual-region rendering, live multimodal visual inference, physical visual-asset storage under `.data/`, byte-level SHA-256 verification, backend-private asset staging/transfer alongside `DocumentExtractor`, and shared AI expenditure accounting hooks. Hybrid PDF acceptance includes the operational Gemini v2 structured-table regression.
- **`PF-04.5` — DOCX and PPTX adapters**: Office ZIP/OOXML parsing with truthful OPC relationship classification (isolating PPTX speaker notes and floating DOCX text boxes), native math/table recovery, and Office table mapping and fidelity checks.
- **`PF-04.6` — Educator-facing ingestion UI**: Frontend upload, extraction review/warning display, and source selection workflows.
- **`PF-04.7` — Integration and independent acceptance**: End-to-end Phase 04 integration verification and independent technical acceptance audit.
- **Phase 05 & later**: Shared AI-provider abstraction (`AI_PROVIDER=mock` first, then evaluated Gemini free-tier), cross-module expenditure ledger, and output-domain image support (explicitly deferred).
