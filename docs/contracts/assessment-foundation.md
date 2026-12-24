# Assessment & Question Foundation Contract (`PF-02.3`)

> **Status**: Common assessment base contracts (`PF-02.3`) are implemented in `@paperforge/shared` and independently technically accepted (`PF-02.3-D` / `PF-02.3-R1`). Specialized [Examination (`PF-02.4`)](./exam-domain.md) and [Quiz (`PF-02.5`)](./quiz-domain.md) contracts are technically accepted, and the canonical `AssessmentSchema` discriminated union (`PF-02.8`) is **technically accepted (`PF-02.8-R1-V`; `OBS-P02-022`–`024` closed; module-owner review pending)**. Individual module-owner review for Modules 2–3, persistence (Phase 03), and editor/export engines remain pending (see [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md), [`PortableContent` Contract](./portable-content.md), and [Phase 02 Handover Guide](../development/phase-02-handover.md)).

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

### Optional paper presentation

[ADR-0013](../architecture/decisions/0013-assessment-handout-presentation.md) records the approval and compatibility rules for course codes and continuous numbering.

`AssessmentBase.presentationProfile` uses `AssessmentPresentationProfileSchema`. Existing records can omit it without a migration.
`DEFAULT_PRESENTATION_PROFILE` uses standard paper and numbering styles, English labels, square-bracket marks, plain page numbers, and no cover, confidentiality label, continuation marker, cover page count or write-in space.
The optional `headerMeta` holds institution, faculty or school, academic session, course code and title, running code, and primary and secondary duration labels and instructions.
Exports print the document's course code. `headerMeta.courseCode` replaces it, and `null` records that the author cleared it. `printedCourseCode` applies this rule.
`continuousNumbering` numbers questions through the whole exam. Without it, each section restarts at 1, so papers saved earlier keep their numbers. `newExamProfile` turns it on for new exams. `sectionStarts` gives every view the same numbers.
`runningChrome.showCoverPageCount` requests a count computed at export. The profile never stores a page count.

## 3. UUID Identity Semantics and Derived Display Numbering

- Assessment and question `id` values must be valid RFC 4122 / RFC 9562 **UUID v4** strings (`ASM-INV-01`); accepted casing is preserved.
- Identities are opaque and independent of array index, title, or displayed question labels (`1`, `2(a)`). Display numbering in Module 3 is derived from current assessment structure and ordering rather than stored as an editable identity field.

## 4. Cognitive Levels and Difficulty Metadata

- **`CognitiveLevel`** (Bloom's Revised Taxonomy, lowercase): `"remember"`, `"understand"`, `"apply"`, `"analyze"`, `"evaluate"`, `"create"`.
- **`DifficultyLevel`**: `"easy"`, `"medium"`, `"hard"`.
- Both fields are optional and independent in the common question foundation (`ASM-INV-14` / Decision `H`): difficulty is never inferred from cognitive level, marks are never inferred from difficulty, and schema validation does not claim pedagogical correctness. Specialized contracts (`PF-02.4`/`PF-02.5`) may tighten requirements where appropriate.

### Question rewrite previews

Exam and quiz rewrites use `QuestionRewriteRequestSchema`. The request requires a trimmed `instruction` of 1–2,000 characters. Optional `selectedSourceIds` lists 1–16 distinct UUIDv4 source IDs. Omit it to use the question's existing source references.

```json
{
  "instruction": "Use a hospital scenario.",
  "targetDifficulty": "hard",
  "targetCognitiveLevel": "analyze"
}
```

Each target is optional and uses its corresponding level above. The instruction guides content and explicit targets take precedence for their respective levels. The preview preserves omitted labels, marks and blueprint slot IDs. A label change alone cannot produce a preview. Saving an edited question can intentionally diverge from a blueprint's original levels.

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

| ID           | Invariant                                                                                           | Enforcement Boundary                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `ASM-INV-01` | Assessment and question IDs are valid UUID v4 values                                                | `AssessmentBaseSchema`, `QuestionBaseSchema`, `GradedQuestionBaseSchema`                   |
| `ASM-INV-02` | Assessment titles contain non-whitespace content and preserve accepted values                       | `AssessmentBaseSchema`                                                                     |
| `ASM-INV-03` | `PortableContent` has `>= 1` block with meaningful paragraphs and list items                        | `PortableContentSchema`, `ParagraphBlockSchema`, `ListItemSchema`                          |
| `ASM-INV-04` | Text nodes are non-empty; marks are valid, non-empty when present, and unique                       | `TextInlineNodeSchema`                                                                     |
| `ASM-INV-05` | Inline and block LaTeX strings are non-whitespace and preserved verbatim                            | `InlineMathNodeSchema`, `BlockMathSchema`                                                  |
| `ASM-INV-06` | Ordered and unordered lists contain `>= 1` flat list item                                           | `OrderedListBlockSchema`, `UnorderedListBlockSchema`, `ListItemSchema`                     |
| `ASM-INV-07` | Graded mark allocations (`marksHundredths`) are positive safe integer hundredths                    | `MarkUnitsSchema`, `GradedQuestionBaseSchema`                                              |
| `ASM-INV-08` | `sourceReferences` contain valid references with no case-insensitive duplicate pairs                | `SourceReferenceListSchema`                                                                |
| `ASM-INV-09` | All domain objects and nested variants reject unknown fields                                        | `z.strictObject` across all schemas                                                        |
| `ASM-INV-10` | Reject empty editor state and unsupported constructs. Accept literal `codeBlock` only as a block.   | `ContentBlockSchema`, [ADR-0014](../architecture/decisions/0014-assessment-code-blocks.md) |
| `ASM-INV-11` | Malformed LaTeX preserved now; visible rendering diagnostics required later                         | Structural preservation now; Module 3 rendering/export later                               |
| `ASM-INV-12` | `PF-02.2` `SourceReference` reused; resolution (`sourceReferenceResolves`) & edit survival separate | `SourceReferenceListSchema` + `PF-02.2` utility + future editor/persistence                |
| `ASM-INV-13` | Mark conversion is exact, rejects invalid precision/overflow, and round-trips                       | `parseMarkUnits`, `formatMarkUnits`                                                        |
| `ASM-INV-14` | Ungraded `QuestionBase` and graded `GradedQuestionBase` remain separate                             | `QuestionBaseSchema` vs. `GradedQuestionBaseSchema`                                        |

## 8. Canonical `AssessmentSchema` Union (`PF-02.8` — Technically Accepted; Module-Owner Review Pending)

Implemented in `packages/shared/src/schemas/assessment-union.ts` and exported from `"@paperforge/shared"`:

```ts
import {
  AssessmentSchema,
  calculateExamAssessmentMarks,
  calculateQuizAssessmentMarks,
  type Assessment,
} from "@paperforge/shared";
```

- **Exact supported variants & discriminator**:
  `AssessmentSchema = z.discriminatedUnion("kind", [ExamAssessmentSchema, QuizAssessmentSchema])` with `export type Assessment = z.infer<typeof AssessmentSchema>` (`ExamAssessment | QuizAssessment`). Only examination (`kind: "exam"`) and quiz (`kind: "quiz"`) variants belong to the unified assessment union.
- **Separate leaf-module placement rationale**:
  `ExamAssessmentSchema` (`packages/shared/src/schemas/exam/assessment.ts`) and `QuizAssessmentSchema` (`packages/shared/src/schemas/quiz/assessment.ts`) both import `AssessmentBaseSchema` from `packages/shared/src/schemas/assessment.ts`. Defining `AssessmentSchema` in the dedicated leaf module `packages/shared/src/schemas/assessment-union.ts` keeps the shared dependency graph strictly acyclic.
- **Lossless intake & refinement preservation**:
  `AssessmentSchema` composes the accepted specialized schemas without flattening or modifying them. Valid `ExamAssessment` and `QuizAssessment` objects parse with strict structural equality, preserve optional-property presence (`Object.hasOwn` equivalence for omitted vs. explicit `undefined` vs. assigned values), and enforce every examination and quiz `.superRefine` invariant and strict unknown-key check. Structural JSON Schema conversion via `z.toJSONSchema(AssessmentSchema)` yields a serializable two-branch union schema (`oneOf`), while Zod runtime validation remains authoritative (JSON Schema does not encode custom `.superRefine` invariants or establish live Gemini structured-output compatibility).
- **TypeScript narrowing example**:

```ts
function getRequiredOrTotalMarksHundredths(assessment: Assessment): number {
  switch (assessment.kind) {
    case "exam":
      return calculateExamAssessmentMarks(assessment).requiredMarksHundredths;
    case "quiz":
      return calculateQuizAssessmentMarks(assessment).totalMarksHundredths;
  }
}
```

- **Intentional post-generation editing distinction**:
  `AssessmentSchema` validates canonical structural integrity only — it intentionally does **not** embed exam blueprint conformity or quiz generation-config conformity checks. Structurally valid examination or quiz drafts that have been intentionally edited by an educator in Module 3 remain valid under `AssessmentSchema` even when original generation conformity fails.
- **Explicit `SlideDeck` exclusion**:
  Module 4 slide decks (`SlideDeckSchema`) are architecturally separate from assessments, are rejected at runtime by `AssessmentSchema`, and are excluded at compile time from `Assessment`.
- **Variant-specific deterministic utilities**:
  After narrowing on `assessment.kind`, callers invoke the accepted variant-specific utilities directly without unsafe casts:
  - Examination (`kind: "exam"`): `calculateExamAssessmentMarks`, `checkExamBlueprintConformity`, `replaceExamLeafQuestion` ([Examination Domain Contract](./exam-domain.md)).
  - Quiz (`kind: "quiz"`): `calculateQuizAssessmentMarks`, `checkQuizGenerationConformity`, `replaceQuizQuestion` ([Quiz Domain Contract](./quiz-domain.md)).

## 9. Specialized Variants & Representative Fixtures

- **`PF-02.4` (Exam — technically accepted)**: [Examination Domain Contract](./exam-domain.md) (`ExamBlueprintCandidate`, `ExamBlueprint`, `ExamAssessment`, fixed 3-level hierarchy, optional answering policies, descriptive/criteria marking guidance, and pure mark/conformity/replacement utilities).
- **`PF-02.5` (Quiz — technically accepted)**: [Quiz Domain Contract](./quiz-domain.md) (`QuizGenerationConfig`, typed MCQ/True-False/fill-in-the-blank/short-answer schemas, `QuizAssessment`, and pure mark/conformity/replacement utilities).
- **Fixtures & Integration Tests**: Common foundation fixtures (`A`–`R` plus reference lists) live in `packages/shared/tests/fixtures/assessments/` (excluded from `dist/`). Cross-variant union and integration tests live in `packages/shared/tests/assessment-union.test.ts` and `apps/api/tests/phase02-integration.test.ts` (see [Phase 02 Handover Guide](../development/phase-02-handover.md)).
- **Explicit exclusions**: Slide schemas (`PF-02.6`), editor/math/export adapters (`DEC-006`), persistence (Phase 03), ingestion parsers (Phase 04), operational AI services (Phase 05), and HTTP routes.
