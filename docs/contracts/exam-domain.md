# Examination Domain Contract (`PF-02.4`)

> **Status**: Implemented in `@paperforge/shared` (`PF-02.4-C`) and independently technically accepted (`PF-02.4-D` / `PF-02.4-R1-V`: `ACCEPT`; minor observations `OBS-P02-009` on exact `blueprintSlotId` own-property preservation during selective leaf replacement and `OBS-P02-010` on mandatory `structuralSourceReferences` array wording were resolved in `PF-02.4-R1` and independently closed in `PF-02.4-R1-V`). Individual module-owner review (including Module 3 owner review) remains pending; this specification does **not** claim unanimous team sign-off. Defines runtime-independent examination domain schemas (`ExamBlueprintCandidate`, `ExamBlueprint`, `ExamAssessment`) and four pure deterministic utilities only — actual past-paper extraction, educator confirmation workflows, AI generation/regeneration services, persistence, rich-text editing, and PDF export remain unimplemented (see [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md), [`SourceDocument` Contract](./source-document.md), [`PortableContent` Contract](./portable-content.md), and [Assessment Foundation Contract](./assessment-foundation.md)).

## 1. Separation of Candidate, Blueprint, and Assessment

PaperForge models Module 1 examinations across three distinct domain families rather than collapsing template plans, partial extraction outputs, and mutable assessments into one type:

1. **`ExamBlueprintCandidate` (`ExamBlueprintCandidateSchema`)**: Potentially incomplete or inconsistent structural interpretation extracted from a past-year reference paper. Preserves missing allocations, empty sections/groups, printed stated totals, and typed `extractionIssues` for educator review without silently repairing data. Never valid generation input merely because it passes `ExamBlueprintCandidateSchema`.
2. **`ExamBlueprint` (`ExamBlueprintSchema`)**: Strictly valid examination plan (ordered sections, fixed 3-level question slots, positive leaf marks, answering policies, optional generation guidance, and an explicit `structuralSourceReferences` array that may be empty when no structural source is available or used). Contains no generated prompts, model answers, marking schemes, stated totals, extraction issues, or workflow/confirmation flags. Passing `ExamBlueprintSchema` establishes structural validity, not educator confirmation (confirmation is enforced by future Module 1 orchestration).
3. **`ExamAssessment` (`ExamAssessmentSchema`)**: Actual generated or educator-edited examination paper (`kind: "exam"`, extending `AssessmentBaseSchema`). Contains actual `PortableContent` prompts/instructions, stable identities, actual leaf `marksHundredths`, paired `marking` (model answers and descriptive/criteria guidance), instructional `sourceReferences`, and optional blueprint associations. Remains independently valid after intentional post-handoff edits in Module 3.

> **Single Canonical Assessment for Export Views**: Actual question prompts, mark allocations, model answers, and marking criteria live together inside one canonical `ExamAssessment`. Future Module 3 Examination Paper and Marking Scheme export views derive from this same validated assessment rather than maintaining independent editable copies.

### Past-paper presentation

After candidate validation, all extractors infer the optional [presentation profile](./assessment-foundation.md#optional-paper-presentation) locally from selected native text, native table cells in document order and native header/footer paragraphs.
This includes tables omitted from structural evidence without changing provider input or extraction findings.
Auxiliary paragraphs stay outside structural evidence and model requests. Without formatting cues the candidate omits the profile.
Educators can review the inferred settings in the working draft before confirmation.
The candidate records the past paper's exam title, course code, course title and running code, but `createWorkingDraftFromCandidate` leaves them out of the working draft. A new exam prints its own title and course unless the educator enters other header details during review. The rest of the profile carries over.
Draft creation accepts an optional `title` for the new exam. Without one the working draft's title is blank, and the plan can't be confirmed until the educator saves a title.

Generation copies the confirmed blueprint or transient plan's profile onto the assessment. Model output cannot override it, and question replacements preserve it.

## 2. Public Exports and Canonical Fields

All 27 examination Zod schemas, their inferred TypeScript types, the 4 pure deterministic utilities, and utility result/issue types live under `packages/shared/src/schemas/exam/` and are exported exclusively through the single public `"@paperforge/shared"` entry point (`packages/shared/src/index.ts`). Every object schema uses `z.strictObject` and rejects unknown fields (`EXAM-INV-15`).

```ts
import {
  ExamBlueprintCandidateSchema,
  ExamBlueprintSchema,
  ExamAssessmentSchema,
  calculateExamBlueprintMarks,
  calculateExamAssessmentMarks,
  checkExamBlueprintConformity,
  replaceExamLeafQuestion,
  type ExamAssessment,
  type ExamBlueprint,
  type ExamBlueprintCandidate,
  type ExamMarksSummary,
} from "@paperforge/shared";
```

### Common Examination Schemas (3)

| Exported Schema              | Inferred Type          | Canonical Shape                                                                                                                                                                                     |
| :--------------------------- | :--------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ExamAnsweringPolicySchema`  | `ExamAnsweringPolicy`  | `{ mode: "all" } \| { mode: "choose", requiredCount: PositiveSafeInt }`                                                                                                                             |
| `ExamMarkingCriterionSchema` | `ExamMarkingCriterion` | `{ id: UUIDv4, description: PortableContent, marksHundredths: MarkUnits }`                                                                                                                          |
| `ExamMarkingGuidanceSchema`  | `ExamMarkingGuidance`  | `{ mode: "descriptive", modelAnswer: PortableContent, guidance: PortableContent } \| { mode: "criteria", modelAnswer: PortableContent, criteria: ExamMarkingCriterion[], notes?: PortableContent }` |

### Validated Blueprint Schemas (7)

| Exported Schema                   | Inferred Type               | Canonical Shape                                                                                                                                                      |
| :-------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ExamBlueprintLeafSlotSchema`     | `ExamBlueprintLeafSlot`     | `{ id: UUIDv4, kind: "question", marksHundredths: MarkUnits, cognitiveLevel?: CognitiveLevel, difficulty?: DifficultyLevel, guidance?: string }`                     |
| `ExamBlueprintSubGroupSlotSchema` | `ExamBlueprintSubGroupSlot` | `{ id: UUIDv4, kind: "group", guidance?: string, children: ExamBlueprintLeafSlot[] (min 1) }`                                                                        |
| `ExamBlueprintSubItemSchema`      | `ExamBlueprintSubItem`      | `ExamBlueprintLeafSlot \| ExamBlueprintSubGroupSlot`                                                                                                                 |
| `ExamBlueprintGroupSlotSchema`    | `ExamBlueprintGroupSlot`    | `{ id: UUIDv4, kind: "group", guidance?: string, children: ExamBlueprintSubItem[] (min 1) }`                                                                         |
| `ExamBlueprintItemSchema`         | `ExamBlueprintItem`         | `ExamBlueprintLeafSlot \| ExamBlueprintGroupSlot`                                                                                                                    |
| `ExamBlueprintSectionSchema`      | `ExamBlueprintSection`      | `{ id: UUIDv4, title: string, instructions?: string, answeringPolicy: ExamAnsweringPolicy, targetDifficulty?: DifficultyLevel, items: ExamBlueprintItem[] (min 1) }` |
| `ExamBlueprintSchema`             | `ExamBlueprint`             | `{ id: UUIDv4, title: string, targetDifficulty?: DifficultyLevel, structuralSourceReferences: SourceReferenceList, sections: ExamBlueprintSection[] (min 1) }`       |

### Candidate Evidence & Candidate Blueprint Schemas (10)

| Exported Schema                            | Inferred Type                        | Canonical Shape                                                                                                                                                                                                                                              |
| :----------------------------------------- | :----------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StatedMarkTotalSchema`                    | `StatedMarkTotal`                    | `{ marksHundredths: MarkUnits, basis: "offered" \| "required" \| "unknown" }`                                                                                                                                                                                |
| `ExamBlueprintExtractionIssueCodeSchema`   | `ExamBlueprintExtractionIssueCode`   | 13-value enum (see Section 7)                                                                                                                                                                                                                                |
| `ExamBlueprintExtractionIssueSchema`       | `ExamBlueprintExtractionIssue`       | `{ code, severity: "warning" \| "blocking", message: string, resolution?: "enter-mark", targetId?: UUIDv4, sourceReference?: SourceReference, additionalSourceReferences?: SourceReferenceList, evidenceText?: string }`                                     |
| `ExamBlueprintCandidateLeafSlotSchema`     | `ExamBlueprintCandidateLeafSlot`     | `{ id: UUIDv4, kind: "question", marksHundredths?: MarkUnits, cognitiveLevel?: CognitiveLevel, difficulty?: DifficultyLevel, guidance?: string }`                                                                                                            |
| `ExamBlueprintCandidateSubGroupSlotSchema` | `ExamBlueprintCandidateSubGroupSlot` | `{ id: UUIDv4, kind: "group", guidance?: string, statedTotals?: StatedMarkTotal[] (min 1), children: ExamBlueprintCandidateLeafSlot[] }`                                                                                                                     |
| `ExamBlueprintCandidateSubItemSchema`      | `ExamBlueprintCandidateSubItem`      | `ExamBlueprintCandidateLeafSlot \| ExamBlueprintCandidateSubGroupSlot`                                                                                                                                                                                       |
| `ExamBlueprintCandidateGroupSlotSchema`    | `ExamBlueprintCandidateGroupSlot`    | `{ id: UUIDv4, kind: "group", guidance?: string, statedTotals?: StatedMarkTotal[] (min 1), children: ExamBlueprintCandidateSubItem[] }`                                                                                                                      |
| `ExamBlueprintCandidateItemSchema`         | `ExamBlueprintCandidateItem`         | `ExamBlueprintCandidateLeafSlot \| ExamBlueprintCandidateGroupSlot`                                                                                                                                                                                          |
| `ExamBlueprintCandidateSectionSchema`      | `ExamBlueprintCandidateSection`      | `{ id: UUIDv4, title?: string, instructions?: string, answeringPolicy?: ExamAnsweringPolicy, targetDifficulty?: DifficultyLevel, statedTotals?: StatedMarkTotal[] (min 1), items: ExamBlueprintCandidateItem[] }`                                            |
| `ExamBlueprintCandidateSchema`             | `ExamBlueprintCandidate`             | `{ id: UUIDv4, title?: string, targetDifficulty?: DifficultyLevel, structuralSourceReferences: SourceReferenceList, statedTotals?: StatedMarkTotal[] (min 1), sections: ExamBlueprintCandidateSection[], extractionIssues: ExamBlueprintExtractionIssue[] }` |

### Actual Examination Schemas (7)

| Exported Schema              | Inferred Type          | Canonical Shape                                                                                                                                                       |
| :--------------------------- | :--------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ExamLeafQuestionSchema`     | `ExamLeafQuestion`     | Extends `GradedQuestionBaseSchema` with `{ kind: "question", blueprintSlotId?: UUIDv4, marking: ExamMarkingGuidance }`                                                |
| `ExamSubquestionGroupSchema` | `ExamSubquestionGroup` | `{ id: UUIDv4, kind: "group", blueprintSlotId?: UUIDv4, prompt?: PortableContent, sourceReferences: SourceReferenceList, children: ExamLeafQuestion[] (min 1) }`      |
| `ExamSubquestionItemSchema`  | `ExamSubquestionItem`  | `ExamLeafQuestion \| ExamSubquestionGroup`                                                                                                                            |
| `ExamQuestionGroupSchema`    | `ExamQuestionGroup`    | `{ id: UUIDv4, kind: "group", blueprintSlotId?: UUIDv4, prompt?: PortableContent, sourceReferences: SourceReferenceList, children: ExamSubquestionItem[] (min 1) }`   |
| `ExamQuestionItemSchema`     | `ExamQuestionItem`     | `ExamLeafQuestion \| ExamQuestionGroup`                                                                                                                               |
| `ExamSectionSchema`          | `ExamSection`          | `{ id: UUIDv4, blueprintSectionId?: UUIDv4, title: string, instructions?: PortableContent, answeringPolicy: ExamAnsweringPolicy, items: ExamQuestionItem[] (min 1) }` |
| `ExamAssessmentSchema`       | `ExamAssessment`       | Extends `AssessmentBaseSchema` with `{ kind: "exam", blueprintId?: UUIDv4, sections: ExamSection[] (min 1) }`                                                         |

## 3. Fixed Three-Level Hierarchy, Ungraded Groups, and Graded Leaves

All three examination families enforce a fixed, non-recursive maximum depth of **three** levels (`EXAM-INV-03`):

```text
Depth 1 (Section items)
├── Leaf ("question")
└── Group ("group", optional stimulus prompt, min 1 child in validated schemas)
    ├── Depth-2 Leaf ("question")
    └── Depth-2 SubGroup ("group", optional prompt, min 1 child in validated schemas)
        └── Depth-3 Leaf ("question")
```

- **Depth 4 is structurally impossible**: Neither `ExamAssessmentSchema`, `ExamBlueprintSchema`, nor `ExamBlueprintCandidateSchema` uses recursive schemas; unsupported deeper structures in source papers are reported via `DEPTH_LIMIT_EXCEEDED` in `ExamBlueprintCandidate.extractionIssues`.
- **Leaf-only marks & marking**: Only `ExamLeafQuestion` / `ExamBlueprintLeafSlot` carry `marksHundredths` (`EXAM-INV-05`) and (on assessments) `marking` (`EXAM-INV-09`). Structural containers never store independent marks, marking guidance, `cognitiveLevel`, or `difficulty`.
- **Optional container `prompt`**: `ExamQuestionGroup` and `ExamSubquestionGroup` compose `UuidV4Schema`, `PortableContentSchema.optional()`, and `SourceReferenceListSchema` directly (rather than extending `QuestionBaseSchema`, which requires `prompt`), supporting both shared-stimulus containers and promptless grouping containers.
- **Plain vs. `PortableContent` instructions**: Blueprint section `instructions` are optional non-whitespace plain strings; actual `ExamSection.instructions` are optional `PortableContent` for rich formatting in Module 3.
- **Derived display numbering**: Display labels (`1`, `1(a)`, `1(a)(i)`) are derived from array order and hierarchy by future UI/export layers, never stored as identities.

## 4. Stable Identities and Blueprint Association Semantics

- All owned and reference IDs must be valid RFC 4122 / RFC 9562 **UUID v4** values (`EXAM-INV-01`), with accepted hexadecimal casing preserved verbatim and all uniqueness/equivalence checks performed case-insensitively (`EXAM-INV-02`).
- **Global owned ID uniqueness**: Within an `ExamAssessment`, all owned IDs (root, sections, groups, leaves, and marking criteria) must be globally unique. Within an `ExamBlueprint` or `ExamBlueprintCandidate`, all owned IDs (root, sections, groups, leaf slots) must be globally unique.
- **Independent assessment identities**: Generated examination entities own fresh UUIDs distinct from blueprint IDs so multiple exam drafts can be generated from one blueprint without primary-key collisions.
- **Consistent optional blueprint associations** on `ExamAssessment`:
  - Any `blueprintSectionId` or `blueprintSlotId` requires `assessment.blueprintId` to be present.
  - Present `blueprintSectionId` values must be unique; present `blueprintSlotId` values must be unique; section and slot association IDs must not overlap; neither may equal `assessment.blueprintId`.
  - Owned examination entity IDs must never equal `blueprintId`, any `blueprintSectionId`, or any `blueprintSlotId`.
  - Educator-added sections or questions in Module 3 may omit `blueprintSectionId` / `blueprintSlotId` freely, and an assessment may retain `blueprintId` even if all original mapped items were removed.

## 5. Section-Level Answering Policies and Offered vs. Required Marks

`ExamAnsweringPolicySchema` supports two section-level modes (`EXAM-INV-08`):

- **`{ mode: "all" }`**: Every top-level item in the section is compulsory (`requiredMarks = offeredMarks`).
- **`{ mode: "choose", requiredCount }`**: Requires `1 <= requiredCount < items.length` (so at least 2 top-level items exist; choosing all available items must use `"all"`), and every top-level item in the section must have the **exact same derived total marks** (internal subquestion splits may vary, e.g., a 15-mark leaf alongside a `6 + 9` group and a `5 + 5 + 5` group).

### Example — 65 Offered / 50 Required Examination

- **Section A** (`mode: "all"`): two compulsory 10-mark (`1000`) questions -> Offered `2000` (`20`), Required `2000` (`20`).
- **Section B** (`mode: "choose", requiredCount: 2`): Q3 leaf `1500` (`15`), Q4 group `600 + 900 = 1500` (`15`), Q5 group `500 + 500 + 500 = 1500` (`15`) -> Offered `4500` (`45`), Required `1500 × 2 = 3000` (`30`).
- **Paper totals**: Offered = **`6500` (`65` marks)**, Required attempt marks = **`5000` (`50` marks)**.

### Example — Parent Question with Derived Marks

- Q1 (`kind: "group"`, prompt omitted) contains `(a)` `400` (`4` marks) and `(b)` `600` (`6` marks). Q1 stores no `marksHundredths`; `calculateExamAssessmentMarks` derives Q1 = `1000` (`10` marks) in pre-order node summaries without double counting in section or paper totals.

## 6. Exact Aggregate Arithmetic and Derived Mark Summaries

All mark calculations reuse `MarkUnitsSchema` (`100` hundredths = `1` mark) and accumulate intermediate sums and products using exact `BigInt` arithmetic, verifying every group, section offered/required, paper offered/required, and criterion aggregate against `BigInt(Number.MAX_SAFE_INTEGER)` (`9007199254740991n`) before converting back to `number` (`EXAM-INV-06`, `EXAM-INV-07`). No `BigInt` values are returned in canonical objects.

- **Boundary behavior**: `9007199254740990 + 1 = 9007199254740991` passes; `9007199254740990 + 2 = 9007199254740992` is rejected. An optional section whose offered total overflows is rejected even if its required total fits.
- **Public utilities**:
  - `calculateExamBlueprintMarks(blueprint: ExamBlueprint): ExamMarksSummary`
  - `calculateExamAssessmentMarks(assessment: ExamAssessment): ExamMarksSummary`
  - Returns `{ offeredMarksHundredths, requiredMarksHundredths, sections: [{ sectionId, offeredMarksHundredths, requiredMarksHundredths }], nodes: [{ nodeId, marksHundredths }] }`, with sections in array order, nodes in deterministic depth-first pre-order (groups before descendants; criterion IDs excluded), original UUID spelling preserved, and defensive `RangeError` if an unvalidated overflowing input is cast through TypeScript.

## 7. Marking Guidance, Candidate Evidence, Difficulty, and Source Roles

### Marking Guidance (`EXAM-INV-09`, `EXAM-INV-10`)

- **`"descriptive"`**: Required `modelAnswer` + holistic `guidance` (`PortableContent`), no criterion allocations.
- **`"criteria"`**: Required `modelAnswer` + non-empty `criteria` (unique UUID v4s disjoint from owning leaf ID and all other assessment entity IDs) + optional `notes`, where exact `BigInt` sum of `criteria[*].marksHundredths === BigInt(leaf.marksHundredths)`. Mixed allocated/unallocated criteria lists are forbidden.

### Candidate Extraction Evidence (`EXAM-INV-16`)

- **`statedTotals?: StatedMarkTotal[]`** (non-empty when present, allowed on candidate root, sections, and groups) records printed totals with explicit `basis`: `"offered"`, `"required"`, or `"unknown"`. Multiple entries are preserved verbatim (e.g., both offered `6500` and required `5000`, or conflicting printed totals). An `"unknown"` basis is not automatically a discrepancy.
- **13 Approved Issue Codes**: `MISSING_MARKS`, `INVALID_MARKS`, `UNREADABLE_STRUCTURE`, `TOTAL_MISMATCH`, `SECTION_TOTAL_MISMATCH`, `GROUP_TOTAL_MISMATCH`, `UNEQUAL_OPTIONAL_MARKS`, `INVALID_CHOICE_RULE`, `UNSUPPORTED_OPTIONAL_PATTERN`, `DEPTH_LIMIT_EXCEEDED`, `EMPTY_SECTION`, `EMPTY_GROUP`, `OTHER_EXTRACTION_ISSUE`.
- Each `ExamBlueprintExtractionIssue` requires explicit `severity: "warning" | "blocking"` and non-whitespace `message`, with optional `targetId` (must resolve case-insensitively to an owned entity in the candidate), `sourceReference`, and verbatim `evidenceText`. A finding that covers several passages lists the rest in `additionalSourceReferences`.
- **Candidate exceptions**: Candidates may omit `title`, `answeringPolicy`, or leaf `marksHundredths`, contain empty sections/groups, preserve unsatisfiable typed choice counts (e.g., `requiredCount: 5` on 3 items) or unequal optional marks, and hold aggregate-overflowing allocations for educator review. Structurally invalid typed values (e.g., `marksHundredths: -5` or `requiredCount: 0`) are rejected inside typed fields and preserved as raw `evidenceText` on an extraction issue.

#### Candidate Evidence Examples

- **Missing marks**: Leaf omits `marksHundredths`, accompanied by `{ code: "MISSING_MARKS", severity: "blocking", targetId: leafId, evidenceText: "Q1(a) [unreadable marks]" }`.

A blocking `MISSING_MARKS` finding can specify `resolution: "enter-mark"` for an absent leaf mark. Both AI adapters use the missing-marks category and the original question structure. A group report covers every originally unmarked part. A reported value, a doubtful reading or another concern about the question or its parts still needs review. The question's own label does not count as a reported value when the cited entry starts with it and the rest holds no number, doubtful question mark or marks wording. Withheld, doubtful or unclassified marks still require notes. Saved findings without this field keep their original review rules.

A valid allocation on the same leaf completes the check unless a printed group, section or paper total disagrees. Compare offered and required marks separately under choose-N rules. An unspecified total may match either. Clearing the mark reopens the check. A lecturer can explain a discrepancy, deletion or split in a note. After the part or any allocation contributing to a disputed total changes, remove the old note or confirm that it still applies. Older notes use their saved revision as the starting point.

- **Legitimately differing offered vs. required printed totals**: `statedTotals: [{ marksHundredths: 6500, basis: "offered" }, { marksHundredths: 5000, basis: "required" }]`.
- **Unknown-basis stated total**: `statedTotals: [{ marksHundredths: 5000, basis: "unknown" }]` awaits educator interpretation rather than triggering automatic repair.

### Difficulty, Cognitive Metadata, and Source Roles (`EXAM-INV-13`)

- `ExamBlueprint.targetDifficulty` and `ExamBlueprintSection.targetDifficulty` are advisory generation preferences; explicit `ExamBlueprintLeafSlot.difficulty` and `ExamBlueprintLeafSlot.cognitiveLevel` are strict conformity constraints. Difficulty, cognitive level, and marks remain independent.
- Past-year paper references live exclusively in `structuralSourceReferences` on `ExamBlueprintCandidate` / `ExamBlueprint`. Instructional grounding lives in `sourceReferences` on `ExamAssessment`, groups, and leaves. `SourceDocument` remains role-agnostic; snapshot verification uses `sourceReferenceResolves` (`PF-02.2`).

## 8. Blueprint Conformity, Post-Handoff Editing, and Selective Replacement

### `checkExamBlueprintConformity(assessment, blueprint): ExamBlueprintConformityResult` (`EXAM-INV-11`, `EXAM-INV-12`)

Compares already-validated `ExamAssessment` and `ExamBlueprint` objects across 12 issue codes (`BLUEPRINT_ID_MISMATCH`, `BLUEPRINT_ENTITY_ID_COLLISION`, `SECTION_COUNT_MISMATCH`, `SECTION_SLOT_MISMATCH`, `ANSWERING_POLICY_MISMATCH`, `ITEM_COUNT_MISMATCH`, `NODE_KIND_MISMATCH`, `QUESTION_SLOT_MISMATCH`, `MARKS_MISMATCH`, `COGNITIVE_LEVEL_MISMATCH`, `DIFFICULTY_MISMATCH`, `TOTAL_MARKS_MISMATCH`), returning `{ conforms: true, issues: [] }` or `{ conforms: false, issues }`. Title/instruction wording changes and advisory paper/section `targetDifficulty` do not break conformity.

- **Intentional post-handoff editing example (Scenario K)**: Editing Scenario F's Section A (changing Q1 from `1000` to `1200` with updated criteria, adding an unassociated `500`-unit question, reordering) yields a valid `ExamAssessment` (`7200` offered / `5700` required) that passes `ExamAssessmentSchema` while `checkExamBlueprintConformity` returns `{ conforms: false, issues: [...] }`.

### `replaceExamLeafQuestion(assessment, targetQuestionId, replacement, options?): ExamLeafReplacementResult` (`EXAM-INV-14`)

Pure, immutable, atomic selective replacement for graded leaves at depth 1, 2, or 3:

- Validates inputs (`INVALID_ASSESSMENT`, `INVALID_TARGET_ID`, `INVALID_REPLACEMENT`, `INVALID_BLUEPRINT`), resolves `targetQuestionId` case-insensitively (`TARGET_NOT_FOUND`, `TARGET_NOT_LEAF` for root/sections/groups/criteria), enforces identity/slot/mark preservation (`IDENTITY_MISMATCH`, `BLUEPRINT_SLOT_MISMATCH`, `MARKS_MISMATCH`) while retaining exact original target `id` and `blueprintSlotId` spelling/omission, revalidates the complete resulting `ExamAssessment` (`INVALID_RESULT`), and checks conformity when `options.blueprint` is provided (`BLUEPRINT_NONCONFORMITY`).
- **Successful example (Scenario L)**: Replacing the 9-mark leaf `Q4(b)` in Scenario F preserves `id`, `blueprintSlotId`, `900` hundredths, parent stimulus, all unrelated sections/questions, `6500`/`5000` totals, and blueprint conformity.
- **Unsuccessful example**: Supplying `marksHundredths: 800`, a colliding criterion ID, or a group ID returns `{ ok: false, issues }` leaving both inputs completely unmodified.

## 9. Examination Domain Invariant Registry (`EXAM-INV-01`–`EXAM-INV-16`)

> Domain validation guarantees structural, referential, and arithmetic integrity only — never factual accuracy, physical PDF fidelity, or pedagogical quality.

| ID            | Invariant                                                                                                     | Enforcement Boundary                                         |
| :------------ | :------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------- |
| `EXAM-INV-01` | Valid UUID v4 owned, association, and reference IDs                                                           | Shared schemas                                               |
| `EXAM-INV-02` | Case-insensitive unique owned IDs, consistent blueprint associations, resolvable candidate issue targets      | Shared schemas                                               |
| `EXAM-INV-03` | Fixed max 3-level hierarchy with non-empty validated sections/groups (candidates allow empty sections/groups) | Shared schemas                                               |
| `EXAM-INV-04` | Meaningful required titles, prompts, answers, and marking content                                             | Shared schemas                                               |
| `EXAM-INV-05` | Only independently graded leaves own `marksHundredths`                                                        | Shared schemas                                               |
| `EXAM-INV-06` | Exact overflow-safe `BigInt` aggregate mark arithmetic (`<= Number.MAX_SAFE_INTEGER`)                         | Shared schemas + `calculateExam*Marks`                       |
| `EXAM-INV-07` | Group, section, and paper totals are derived; `statedTotals` are candidate-only evidence                      | Shared schemas + `calculateExam*Marks`                       |
| `EXAM-INV-08` | Valid compulsory and equal-mark optional answering policies (`1 <= requiredCount < items.length`)             | Shared schemas                                               |
| `EXAM-INV-09` | Every graded leaf carries valid `"descriptive"` or `"criteria"` marking guidance                              | Shared schemas                                               |
| `EXAM-INV-10` | Allocated marking criteria sum exactly to associated leaf marks                                               | Shared schemas                                               |
| `EXAM-INV-11` | Generated examination conformity to supplied confirmed blueprint                                              | `checkExamBlueprintConformity` + future Module 1 services    |
| `EXAM-INV-12` | Independent `ExamAssessment` validity after intentional Module 3 edits                                        | `ExamAssessmentSchema` + future Module 3 save service        |
| `EXAM-INV-13` | Contextual `structuralSourceReferences` vs instructional `sourceReferences` reusing `PF-02.2`/`PF-02.3`       | Shared schemas + `sourceReferenceResolves` + future services |
| `EXAM-INV-14` | Immutable, atomic selective leaf replacement                                                                  | `replaceExamLeafQuestion` + future Module 1 persistence      |
| `EXAM-INV-15` | Strict object validation (`z.strictObject`) throughout all examination contracts                              | Shared schemas                                               |
| `EXAM-INV-16` | Candidate evidence preservation; explicit educator confirmation required before generation                    | Candidate schemas now; future Module 1 workflow/confirmation |

## 10. Representative Synthetic Fixtures, Unsupported Patterns, and Deferred Responsibilities

- **Synthetic fixtures** (test-only, excluded from `dist/`, under `packages/shared/tests/fixtures/exams/`): Cover all 12 synthetic scenarios **A–L** plus clean, incomplete, rich-evidence, and negative candidate fixtures. None represent actual USM examination papers.
- **Explicitly unsupported patterns** (reported via extraction issues/validation errors rather than silently approximated): depth > 3 nesting, unequal-mark optional choices, mixed compulsory+optional items inside one indivisible section, multiple optional groups in one section, subquestion-level optionality, cross-section selection rules, conditional exclusions, bonus marks, zero-mark graded leaves, diagram/table-dependent prompts (`DEF-002`), and automated student grading.
- **Deferred responsibilities**: Past-paper extraction (`DEC-004`), educator confirmation & candidate promotion workflows, AI generation/regeneration orchestration (`PF-02.7`/Phase 05, `DEC-003`), SQLite persistence (Phase 03, `DEC-001`), rich editing & A4/PDF export (Module 3, `DEC-006`), quiz specialization (`PF-02.5`), canonical `AssessmentSchema` union (`PF-02.8`), display numbering formatters, and whole-group regeneration.
