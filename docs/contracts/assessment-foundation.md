# Assessment & Question Foundation Contract (`PF-02.3`)

> **Status**: Implemented in `@paperforge/shared` (`PF-02.3-C`) and independently technically accepted (`PF-02.3-D` / `PF-02.3-R1`). Individual module-owner review for Modules 2–3 remains pending. Defines common assessment metadata, ungraded and graded question bases, exact hundredths mark representation/utilities, cognitive/difficulty enums, and deduplicated `SourceReferenceList` validation — specialized exam (`PF-02.4`) and quiz (`PF-02.5`) schemas, persistence (Phase 03), and editor/export engines remain pending (see [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md) and [`PortableContent` Contract](./portable-content.md)).

## 1. Public Contracts Overview

Implemented in `packages/shared/src/schemas/assessment.ts` and exported from `"@paperforge/shared"`:

```ts
import {
  PortableContentSchema,
  AssessmentBaseSchema,
  QuestionBaseSchema,
  GradedQuestionBaseSchema,
  MarkUnitsSchema,
  CognitiveLevelSchema,
  DifficultyLevelSchema,
  SourceReferenceListSchema,
  MARK_UNITS_PER_MARK,
  parseMarkUnits,
  formatMarkUnits,
  type PortableContent,
  type AssessmentBase,
  type QuestionBase,
  type GradedQuestionBase,
  type MarkUnits,
  type CognitiveLevel,
  type DifficultyLevel,
  type SourceReferenceList,
} from "@paperforge/shared";
```

| Exported Schema / Symbol    | Inferred Type         | Canonical Shape / Signature                                                                                                                   |
| --------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `AssessmentBaseSchema`      | `AssessmentBase`      | `{ id: UUIDv4, title: non-whitespace string, sourceReferences: SourceReference[] }`                                                           |
| `QuestionBaseSchema`        | `QuestionBase`        | `{ id: UUIDv4, prompt: PortableContent, sourceReferences: SourceReference[], cognitiveLevel?: CognitiveLevel, difficulty?: DifficultyLevel }` |
| `GradedQuestionBaseSchema`  | `GradedQuestionBase`  | `QuestionBase & { marksHundredths: MarkUnits }` (composed via `QuestionBaseSchema.extend(...)`)                                               |
| `MarkUnitsSchema`           | `MarkUnits`           | Positive safe integer (`100` units = `1` mark)                                                                                                |
| `MARK_UNITS_PER_MARK`       | `100`                 | Constant `100`                                                                                                                                |
| `parseMarkUnits`            | _(function)_          | `(input: string) => MarkUnits \| null`                                                                                                        |
| `formatMarkUnits`           | _(function)_          | `(units: MarkUnits) => string`                                                                                                                |
| `CognitiveLevelSchema`      | `CognitiveLevel`      | `"remember" \| "understand" \| "apply" \| "analyze" \| "evaluate" \| "create"`                                                                |
| `DifficultyLevelSchema`     | `DifficultyLevel`     | `"easy" \| "medium" \| "hard"`                                                                                                                |
| `SourceReferenceListSchema` | `SourceReferenceList` | `SourceReference[]` with case-insensitive duplicate-pair rejection                                                                            |

## 2. `AssessmentBase`, `QuestionBase`, and `GradedQuestionBase`

- **`AssessmentBase`**: Common root metadata (`id`, exact non-whitespace `title`, explicit `sourceReferences` array, empty `[]` permitted). Intentionally omits `kind`, `sections`, `questions`, `blueprintId`, totals, timestamps, approval states, and ownership fields until specialized/infrastructure phases.
- **`QuestionBase` vs. `GradedQuestionBase` (`ASM-INV-14`)**:
  - `QuestionBase` is **ungraded** and strictly **rejects** `marksHundredths` (and any ambiguous `marks` field), avoiding forcing future `PF-02.4` examination parent containers to carry independent mark allocations. _(Note: `QuestionBase` requires a meaningful `prompt` for common question components without pre-judging how `PF-02.4` models promptless section/question containers.)_
  - `GradedQuestionBase` extends `QuestionBaseSchema` cleanly in Zod `4.6.7`, preserving strict unknown-field rejection, nested `PortableContentSchema` validation, and `SourceReferenceListSchema` deduplication while requiring `marksHundredths: MarkUnitsSchema`.
  - Neither base includes answers, options, rubrics, marking criteria, subquestions, display numbering, or transient editor state.

## 3. UUID Identity Semantics and Derived Display Numbering

- Assessment and question `id` values must be valid RFC 4122 / RFC 9562 **UUID v4** strings (`ASM-INV-01`); accepted casing is preserved.
- Identities are opaque and independent of array index, title, or displayed question labels (`1`, `2(a)`). Display numbering in Module 3 is derived from current assessment structure and ordering rather than stored as an editable identity field.

## 4. Cognitive Levels and Difficulty Metadata

- **`CognitiveLevel`** (Bloom's Revised Taxonomy, lowercase): `"remember"`, `"understand"`, `"apply"`, `"analyze"`, `"evaluate"`, `"create"`.
- **`DifficultyLevel`**: `"easy"`, `"medium"`, `"hard"`.
- Both fields are optional and independent in the common question foundation (`ASM-INV-14` / Decision `H`): difficulty is never inferred from cognitive level, marks are never inferred from difficulty, and schema validation does not claim pedagogical correctness. Specialized contracts (`PF-02.4`/`PF-02.5`) may tighten requirements where appropriate.

## 5. `SourceReferenceList` Semantics

- Reuses the accepted `PF-02.2` [`SourceReferenceSchema`](./source-document.md) (`{ documentId: UUIDv4, segmentId?: UUIDv4 }`) with zero competing provenance fields.
- Requires an explicit array (`[]` is valid) and rejects duplicate `(documentId, segmentId)` pairs using **case-insensitive UUID comparison** (`ASM-INV-08`), reporting the duplicate entry index in the Zod issue path while preserving original UUID casing and array order.
- Document-level (`{ documentId }`, or `{ documentId, segmentId: undefined }`) and segment-level (`{ documentId, segmentId }`) references to the same document are distinct and may coexist.
- Structural validation does not verify target existence; referential resolution against a `SourceDocument` snapshot uses `sourceReferenceResolves` (`PF-02.2`).

## 6. Exact Mark Representation and Conversion Utilities

### Fixed-Precision Hundredths (`marksHundredths` / `MARK_UNITS_PER_MARK = 100`)

Graded questions always use the explicit field name **`marksHundredths`** (`MarkUnitsSchema`: positive safe integer, `1`..`Number.MAX_SAFE_INTEGER`) so internal hundredths are never confused with whole marks (`ASM-INV-07`):

- **`500` internal units = `5` marks** (not 500 marks!)
- `100` internal units = `1` mark · `275` = `2.75` marks · `50` = `0.5` marks · `25` = `0.25` marks · `1` = `0.01` marks · `10000` = `100` marks.
- Rejects `0`, negative numbers, fractions (`2.5`), unsafe integers, `NaN`, `±Infinity`, and strings (no coercion).

### `parseMarkUnits(input: string): MarkUnits | null` (`ASM-INV-13`)

- Accepts strict ASCII decimal mark strings matching `/^([0-9]+)(?:\.([0-9]{1,2}))?$/` with no signs, exponents, commas/underscores, surrounding whitespace, or line terminators (`\r`/`\n`), and never rounds or trims silently.
- Converts via exact decimal-string normalization and bounded 16-digit safe-integer accumulation (never `Math.round(Number(input) * 100)`), preventing IEEE-754 precision drift (`0.1 + 0.2 !== 0.3`) and avoiding expensive `BigInt` work on oversized strings.
- Returns `null` for zero (`"0"`, `"0.00"`), `> 2` decimal places (`"2.755"`), malformed strings, and overflow above `Number.MAX_SAFE_INTEGER`:
  - `parseMarkUnits("90071992547409.91")` -> `9007199254740991` (`Number.MAX_SAFE_INTEGER`)
  - `parseMarkUnits("90071992547409.92")` -> `null`

### `formatMarkUnits(units: MarkUnits): string` (`ASM-INV-13`)

- Validates positive safe integer input (throwing `RangeError` otherwise) and decomposes via exact `BigInt` quotient/remainder by `100n` (never floating-point division/`toFixed()`), stripping unnecessary trailing zeros with no locale or exponent formatting:
  - `1 -> "0.01"`, `50 -> "0.5"`, `100 -> "1"`, `250 -> "2.5"`, `275 -> "2.75"`, `500 -> "5"`, `9007199254740991 -> "90071992547409.91"`.
- Guarantees exact round-trip identity `parseMarkUnits(formatMarkUnits(units)) === units` across the entire valid `MarkUnits` range.

### Future Aggregate Overflow Responsibility

`PF-02.3` validates individual positive mark allocations only. Summing multiple individually safe `MarkUnits` values can exceed `Number.MAX_SAFE_INTEGER`; future `PF-02.4` and `PF-02.5` aggregate/section/blueprint mark validators must explicitly detect safe-integer overflow.

## 7. Domain Invariant Registry (`ASM-INV-01`–`ASM-INV-14`)

| ID           | Invariant                                                                                           | Enforcement Boundary                                                        |
| ------------ | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `ASM-INV-01` | Assessment and question IDs are valid UUID v4 values                                                | `AssessmentBaseSchema`, `QuestionBaseSchema`, `GradedQuestionBaseSchema`    |
| `ASM-INV-02` | Assessment titles contain non-whitespace content and preserve accepted values                       | `AssessmentBaseSchema`                                                      |
| `ASM-INV-03` | `PortableContent` has `>= 1` block with meaningful paragraphs and list items                        | `PortableContentSchema`, `ParagraphBlockSchema`, `ListItemSchema`           |
| `ASM-INV-04` | Text nodes are non-empty; marks are valid, non-empty when present, and unique                       | `TextInlineNodeSchema`                                                      |
| `ASM-INV-05` | Inline and block LaTeX strings are non-whitespace and preserved verbatim                            | `InlineMathNodeSchema`, `BlockMathSchema`                                   |
| `ASM-INV-06` | Ordered and unordered lists contain `>= 1` flat list item                                           | `OrderedListBlockSchema`, `UnorderedListBlockSchema`, `ListItemSchema`      |
| `ASM-INV-07` | Graded mark allocations (`marksHundredths`) are positive safe integer hundredths                    | `MarkUnitsSchema`, `GradedQuestionBaseSchema`                               |
| `ASM-INV-08` | `sourceReferences` contain valid references with no case-insensitive duplicate pairs                | `SourceReferenceListSchema`                                                 |
| `ASM-INV-09` | All domain objects and nested variants reject unknown fields                                        | `z.strictObject` across all schemas                                         |
| `ASM-INV-10` | Empty editor state and unsupported editor constructs must not silently become saved content         | Structural schema validation now; Module 3 editor adapter later             |
| `ASM-INV-11` | Malformed LaTeX preserved now; visible rendering diagnostics required later                         | Structural preservation now; Module 3 rendering/export later                |
| `ASM-INV-12` | `PF-02.2` `SourceReference` reused; resolution (`sourceReferenceResolves`) & edit survival separate | `SourceReferenceListSchema` + `PF-02.2` utility + future editor/persistence |
| `ASM-INV-13` | Mark conversion is exact, rejects invalid precision/overflow, and round-trips                       | `parseMarkUnits`, `formatMarkUnits`                                         |
| `ASM-INV-14` | Ungraded `QuestionBase` and graded `GradedQuestionBase` remain separate                             | `QuestionBaseSchema` vs. `GradedQuestionBaseSchema`                         |

## 8. Future Specialization & Representative Fixtures

- **`PF-02.4` (Exam)**: Blueprints, sections, subquestions, optional groups, aggregate mark validation, model answers, and marking schemes/rubrics (composing `QuestionBase`, `GradedQuestionBase`, `AssessmentBase`, and `PortableContent`).
- **`PF-02.5` (Quiz)**: MCQ/True-False/fill-in-blank/short-answer variants, grading rules, explanations, and Moodle mappings (composing `GradedQuestionBase`, `AssessmentBase`, and `PortableContent`).
- **Canonical `AssessmentSchema` union**: Deferred until both `ExamAssessmentSchema` (`PF-02.4`) and `QuizAssessmentSchema` (`PF-02.5`) exist; no placeholder union is exported in `PF-02.3`.
- **Fixtures**: Deterministic synthetic fixtures (Fixtures `A`–`R` plus valid/invalid reference lists) live in `packages/shared/tests/fixtures/assessments/` (excluded from `dist/`).
- **Explicit exclusions**: Exam/quiz variants, blueprints, aggregate mark sums, slide schemas, editor/math/export adapters, persistence, ingestion, AI services, and HTTP routes.
