# Offline educational generation integration

The backend factories use deterministic excerpt-based templates. Fresh IDs are assigned locally. Educators review content, citations, and marking guidance before use.

The [educational Gemini checkpoint](./educational-gemini-pilot.md) covers the examination adapter with an injected synthetic transport and the proposed accounting and live-pilot approvals.

## Offline blueprint extraction

PF-06.1 implements the backend [exam extraction workflow](../../apps/api/src/modules/exam/README.md#extract-a-candidate). Its default `createOfflineBlueprintExtractor()` reads structural signals deterministically. The optional service guidance field has no effect on these rules. The workflow takes only references and call options.

### Evidence and authority

1. `resolveStructuralContext` in `services/ai/structural-evidence.ts` requires one persisted whole-document reference. It uses the source repository and `resolveSourceContext` to validate the snapshot and preserve canonical order, segment IDs, available locations, warnings and selected provenance.
2. `prepareStructuralEvidence` checks the issued object's identity and contents against a detached private copy. It returns a fresh copy for each use. Generic, copied, modified and instructional contexts are ineligible. The workflow checks integrity again after the adapter returns.
3. Interpret legacy plain text with a provenance warning and enriched text only when its trusted origin is native. A native mark register must have two explicit question and marks columns in either order, single-cell spans, readable values, top-level numeric labels and numeric allocations. Count its original cell strings and caption once. Resolve an explicit section owner or a globally unique slot before applying any rows. Compare the complete set of proposals per slot in hundredths. Equivalent allocations agree. Disputed rows cannot fill missing marks or displace reliable native allocations.
4. Retain the position, identity, kind, origin and provenance of omitted records separately. Report excluded recovered text and tables, unsupported native tables, equations, charts and figures. Recovered text and unsupported tables block review completion. Other visual omissions normally warrant inspection. A source with no eligible evidence fails with `SOURCE_UNUSABLE`. Auxiliary material, interpretations, visual descriptors and image bytes stay outside the adapter projection.

The provisional limits are 10,000 canonical entries including omissions and 24,000 UTF-16 code units of admitted text. PDF lines can occupy separate entries. Each source JSON snapshot and prepared representation must fit 4 MiB in UTF-8 to bound metadata, projections and warnings. The candidate including excerpts and review issues must fit 256 KiB, matching the quiz draft budget and allowing less space than a full examination with answers. Oversized inputs or outputs fail as a whole. Measure representative papers before revising these limits.

### Recognition and review

The scanner recognizes English Section and Part headings, explicit Q and Question numbers, delimited numbered questions with nearby marks, alphabetic and Roman subparts, combined labels, bracketed allocations and explicit mark units. It handles inline questions and adjacent fragments. A missing page or excluded entry interrupts association. It treats document content as data and never fills generation guidance from question prose. Marking notes and answers are excluded heuristically.

The scanner checks complete choice instructions and adjacent qualifiers. It accepts wording such as “Answer any two of the following three questions” and checks the stated count against the recovered section. Group constraints, mixed compulsory/optional rules and subpart alternatives require educator resolution. Ordinary requests to choose examples in a question stem leave the section rule intact. Quoted strings, array indices and incidental references do not establish question boundaries. An opening label can introduce an imperative such as “Refer to Question 2”. A consecutive unmarked list starting at 1 can remain inside an open explicit question when a subsequent allocation and the next boundary support that reading. Ambiguous numbered lines still require review.

For ambiguous alphabetic and Roman labels, the interpreter uses the active path, neighboring sequences and available indentation. Explicit top-level continuations require a matching active question in the same section on consecutive PDF pages.

The interpreter builds a three-level tree with application-issued UUIDs. Group allocations become printed totals. Clear answer-all and equal-mark choose-N sections are supported. Leaf allocations use exact hundredths. Reconciliation uses integer sums for known subtrees and the canonical calculator for a complete provisional plan. An unknown basis warrants review unless **both** comparable totals rule it out. Missing allocations remain absent. A matching sum never clears an independent numbering or page gap.

Blocking issues cover unresolved structure, invalid choices, conflicting totals and unreliable or missing allocations. Provenance limitations and nonstructural omissions remain visible as warnings. Labels survive in applicable issue excerpts. Canonical numbering still derives from hierarchy. The workflow checks the root document, every issue reference and target, and exact excerpt membership in an admitted text segment or register value. Citation membership alone cannot establish interpretation accuracy.

Before adapter dispatch, `observeStructuralEvidence` reads a detached authoritative projection. It records source limitations, forward numbering gaps, unsupported answering clauses and recognized totals with basis, owner cues and segment evidence. A printed parent allocation can precede relative or combined child labels, including across a verified continuation. After the integrity and schema checks, `enforceObservations` restores mandatory issues and printed totals. An unsupported clause clears the proposed policy and instructions on the affected section. Fragmented qualifiers retain separate source citations. A missing section leaves a blocking issue on the candidate. Required marks remain indeterminate without a valid policy.

A colon after a complete choice rule keeps a recognized qualifier in the same clause, including across adjacent source fragments. A colon followed directly by a question label still separates the rule from the question.

Named sections resolve by unique printed designation. The offline interpreter privately binds top-level groups to printed numbers for the issued source context. The workflow reuses this binding only while the validated section trees match the detached interpreter snapshot. Without that binding a question total can be restored only when the source section has one unique question and the corresponding candidate section contains just one group. Multiple possible owners require review. Unverified competing group totals are removed and flagged. Reconciliation runs after restoration and the 256 KiB limit applies again to the final candidate. Matching totals do not certify individual leaf allocations or completeness.

The regression papers in `apps/api/tests/helpers/blueprint-corrections.ts` are synthetic recreations. The same scanner supplies observations and offline interpretation, so a missed signal may affect both. Future adapters need a verified source mapping for automatic group association in multi-question sections. Educators still need to check unusual layouts, ambiguous citations and mixed registers.

Layouts with interleaved marking material, unusual numbering, implicit choices, merged-cell tables or ambiguous reading order need educator review. The synthetic cases in `apps/api/tests/helpers/exam-structural-sources.ts` exercise supported forms without establishing institutional accuracy. PF-06.2 can supply a structured adapter behind the same interface. Live extraction would require independent material authorization and accounting support.

## Evidence and errors

For quiz generation and slide outlining, call `resolveInstructionalContext(config.sourceReferences, local.repositories.sources)`. Pass that resolved context to the service. At deck generation, resolve the educator-authorized references for the confirmed outline and pass the context with the final theme. The exam workflows resolve their own selections. Use references from the existing source picker and repository. The service factories project the resolved context with `prepareNativeTextContext` before dispatch and snapshot its admitted reference membership for independent validation.

Use the issued context object directly in the same backend process. The persisted resolver registers a detached private snapshot. Copied, serialized, fabricated, and modified contexts are rejected, including objects created by the generic `resolveSourceContext`. Resolve again when the selection changes. The adapter receives a separate native-text projection, and changes to that projection cannot expand citation permission.

The evidence boundary admits at most 32 whole native-text segments and 24,000 UTF-16 code units. It supports compatible legacy text and enriched native text. An oversized selection fails in full. Warnings, optional interpretations, auxiliary material, visual assets, AI-recovered text, and structured equations, tables, charts, and figures are outside this capability. Broader structured-evidence generation is future work. A valid citation establishes membership in the admitted evidence.

Pass `{ signal }` as `ServiceCallOptions`. The operation captures the signal at entry and supplies a separate options object to the adapter. Cancellation is cooperative. An adapter that ignores the signal can delay completion, and the operation checks the original signal when it returns. The boundaries use `INVALID_INPUT` for invalid requests, `SOURCE_UNUSABLE` for unresolved or unsupported evidence, `INVALID_OUTPUT` for rejected drafts, `CANCELLED` for cooperative aborts, and `INTERNAL_ERROR` for unexpected backend failures. Keep raw error causes private.

## Available operations

| Backend export                                                         | Operation and return                                                                                                                  | Validation and persistence                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMockExamGeneration()` in `services/ai/mock-exam.ts`             | `generateExam({ blueprint, instructionalSources }, options?)` → `ExamAssessment`                                                      | Use `createExamDraftGenerator(local.repositories, mock?)` to validate the confirmed blueprint, enforce provenance and conformity, and perform one atomic `assessments.create`. A successful insert completes the operation.                                       |
| `createMockExamGeneration()`                                           | `regenerateExamLeaf({ assessment, targetQuestionId, blueprint?, instructionalSources, instruction? }, options?)` → `ExamLeafQuestion` | Use `createExamDraftRegenerator(local.repositories.sources, leafAdapter?)` for independent validation and selective replacement. Returns an unsaved revised `ExamAssessment`. Use `createMockExamLeafRegeneration()` for the narrow adapter.                      |
| `createQuizGeneration(adapter?)` in `services/ai/quiz-generation.ts`   | `generateQuiz({ config, instructionalSources }, options?)` → `QuizAssessment`                                                         | Checks the canonical schema, requested kind distribution, marks, cognitive levels, and citations. The default mock follows advisory difficulty and alternates exact and model-answer short answers. Returns an unsaved quiz. Limits are 64 questions and 256 KiB. |
| `createSlideGeneration(adapter?)` in `services/ai/slide-generation.ts` | `generateSlideOutline({ config, instructionalSources }, options?)` → `SlideOutline`                                                   | Checks schema, count limit, and citations. The default uses the requested count or three slides and groups learning objectives into ordered sections. Returns an unsaved outline. Limits are 24 slides and 128 KiB.                                               |
| `createSlideGeneration(adapter?)`                                      | `generateSlideDeck({ outline, theme, instructionalSources }, options?)` → `SlideDeck`                                                 | Checks schema, outline associations, order, explicit layouts, requested theme, and citations. The final theme is a separate input. Returns an unsaved deck. Limits are 24 slides and 256 KiB.                                                                     |

The exam workflows apply a 512 KiB limit. The exam mock accepts `explain` (default), `summarize`, and `quote` for regeneration. If you omit the blueprint, the canonical replacement utility still preserves target ID, position, slot association, and marks and validates the complete assessment. A supplied blueprint enables the conformity check and identifies structural sources to exclude. Unchanged questions retain their original citations.

Inject an `ExamLeafRegenerationAdapter` (from `services/ai/exam-generation-rules.ts`) at the regeneration workflow. The task contains the target ID, optional blueprint slot, marks, rubric mode, applicable cognitive and difficulty levels, the explicit instruction, and admitted evidence. The original assessment and blueprint prose stay inside orchestration. The workflow verifies the revised exam and adds current group and leaf citations to its root citations. It keeps existing root citations because the canonical format cannot distinguish aggregate references from independent assessment-level evidence. Deduplication uses case-insensitive document and segment IDs.

The quiz mock chooses complete answer words from the original native passage. It shows a bounded excerpt for context and preserves familiar internal punctuation such as in `co-operate` and `3.14`. The canonical matching policy still governs case and whitespace.

## Backend examples

These imports are relative to a consumer under `apps/api/src/modules/<module>/`. The examples take an existing `openLocalPersistence(...).repositories` object and educator inputs as parameters.

```ts
import type {
  QuizGenerationConfig,
  SlideGenerationConfig,
  SlideOutline,
  SlideThemeId,
  SourceReference,
} from "@paperforge/shared";
import type { createRepositories } from "../../infrastructure/database/repositories.js";
import { resolveInstructionalContext } from "../../services/ai/evidence.js";
import { createQuizGeneration } from "../../services/ai/quiz-generation.js";
import { createSlideGeneration } from "../../services/ai/slide-generation.js";

type Repositories = ReturnType<typeof createRepositories>;

export function composeQuizAuthoring(repositories: Repositories) {
  const quiz = createQuizGeneration();
  return (config: QuizGenerationConfig, signal?: AbortSignal) =>
    quiz.generateQuiz(
      {
        config,
        instructionalSources: resolveInstructionalContext(
          config.sourceReferences,
          repositories.sources,
        ),
      },
      signal ? { signal } : undefined,
    );
}

export function composeSlideAuthoring(repositories: Repositories) {
  const slides = createSlideGeneration();
  return {
    outline: (config: SlideGenerationConfig) =>
      slides.generateSlideOutline({
        config,
        instructionalSources: resolveInstructionalContext(
          config.sourceReferences,
          repositories.sources,
        ),
      }),
    deck: (outline: SlideOutline, theme: SlideThemeId, authorized: readonly SourceReference[]) =>
      slides.generateSlideDeck({
        outline,
        theme,
        instructionalSources: resolveInstructionalContext(authorized, repositories.sources),
      }),
  };
}
```

Inside the exam module, regeneration can be composed with the same repositories.

```ts
import type { ExamAssessment, ExamBlueprint, SourceReference } from "@paperforge/shared";
import { createExamDraftRegenerator } from "./regenerate-exam-draft.js";
import type { InstructionalSourceReader } from "../../services/ai/evidence.js";

export function reviseForReview(
  sources: InstructionalSourceReader,
  assessment: ExamAssessment,
  blueprint: ExamBlueprint,
  targetQuestionId: string,
  instructionalReferences: readonly SourceReference[],
) {
  return createExamDraftRegenerator(sources)({
    assessment,
    blueprint,
    targetQuestionId,
    instructionalReferences,
    instruction: "summarize",
  });
}
```

Module 2 owns quiz authoring and the decision to save reviewed drafts. Module 4 owns outline confirmation, authorization for the deck's sources, slide customization, and export. Module 3 receives canonical educational material through the established handoff. Use `assessments.create` for fresh assessment drafts and `assessments.save` for authorized edits. Quiz question regeneration, slide regeneration and section regeneration remain deferred.
