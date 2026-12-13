# Offline educational generation integration

The backend factories use deterministic excerpt-based templates. Fresh IDs are assigned locally. Educators review content, citations, and marking guidance before use.

The [educational Gemini checkpoint](./educational-gemini-pilot.md) covers the examination adapter with an injected synthetic transport and the proposed accounting and live-pilot approvals.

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

Module 2 owns quiz authoring and the decision to save reviewed drafts. Module 4 owns outline confirmation, authorization for the deck's sources, slide customization, and export. Module 3 receives canonical educational material through the established handoff. Use `assessments.create` for fresh assessment drafts and `assessments.save` for authorized edits. Quiz question regeneration, slide regeneration, section regeneration, and past-paper blueprint extraction remain deferred.
