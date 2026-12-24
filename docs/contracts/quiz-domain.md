# Quiz Domain Contract (`PF-02.5`)

> **Status**: Implemented in `@paperforge/shared` (`PF-02.5-C`) and independently technically accepted (`PF-02.5-D`: `ACCEPT WITH NON-BLOCKING OBSERVATIONS`, verified at `1,047` passing tests across `21` files and `81` public runtime exports; documentation-only observations `OBS-P02-011` through `OBS-P02-014` corrected in this specification during `PF-02.5-F` milestone closure without modifying executable code). Module 2 and Module 3 owner review remains pending; this specification does **not** claim unanimous team sign-off. Defines runtime-independent quiz domain schemas (`QuizGenerationConfig`, four typed `QuizQuestion` variants, `QuizAssessment`) and three pure deterministic utilities (`calculateQuizAssessmentMarks`, `checkQuizGenerationConformity`, `replaceQuizQuestion`) for educator-only formative quiz authoring — actual source document ingestion, AI generation/regeneration services, HTTP routes, persistence, interactive preview UI, rich-text editing, Moodle XML export, and student delivery or automated student grading remain unimplemented (see [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md), [`SourceDocument` Contract](./source-document.md), [`PortableContent` Contract](./portable-content.md), and [Assessment Foundation Contract](./assessment-foundation.md)).

## 1. Separation of Generation Configuration and Actual Assessment

PaperForge separates quiz generation requests from canonical editable quizzes rather than merging generation parameters and persisted questions into one object:

1. **`QuizGenerationConfig` (`QuizGenerationConfigSchema`)**: Ephemeral educator request specifying source references (`min(1)`), per-type requested question counts (`questionCounts`), optional Bloom's Revised Taxonomy constraint set (`cognitiveLevels`), optional advisory `targetDifficulty`, optional `topicFocus`, optional `defaultMarksHundredths` (effective default `100` hundredths = `1` mark when omitted or explicitly `undefined`), and optional `shortAnswerMarksHundredths` for short answers (falls back to the default marks). Carries no persistent entity `id`, AI provider/model/temperature settings, or derived totals.
2. **`QuizAssessment` (`QuizAssessmentSchema`)**: Canonical generated or educator-edited quiz (`kind: "quiz"`, extending `AssessmentBaseSchema`). Contains a flat, non-empty ordered `questions` array of typed quiz items with stable UUID v4 identities, explicit per-question `marksHundredths`, structured answers, required `explanation` (`PortableContent`), and explicit `sourceReferences` arrays (which may be empty when no source associations are available). Quiz assessments and individual quiz questions require explicit `sourceReferences` arrays (omitted or explicitly `undefined` `sourceReferences` are rejected), whereas `QuizGenerationConfig` requires at least one source reference. Once created, a `QuizAssessment` is **independent** of `QuizGenerationConfig` and stays internally valid after intentional educator editing in Module 2 or Module 3.

> **Authoring-Only Scope**: PaperForge is an educator authoring platform. Neither `QuizGenerationConfig` nor `QuizAssessment` models student accounts, attempts, submissions, timers, live quiz hosting, automated student grading, or gradebooks (`DEF-004`).

## 2. Public Exports and Canonical Field Definitions

All **12** public quiz Zod schemas, their **12** inferred TypeScript types, **3** pure deterministic utilities, and **8** utility result/issue/options types live under `packages/shared/src/schemas/quiz/` and are exported exclusively through the single public `"@paperforge/shared"` entry point (`packages/shared/src/index.ts`). Internal helpers (`QuizQuestionBaseSchema`, count schemas, comparison-key, BigInt arithmetic, and cloning helpers) remain strictly unexported. Every object schema uses `z.strictObject` and rejects unknown fields (`QUIZ-INV-12`).

```ts
import {
  QuizGenerationConfigSchema,
  QuizQuestionSchema,
  QuizAssessmentSchema,
  calculateQuizAssessmentMarks,
  checkQuizGenerationConformity,
  quizQuestionMarks,
  replaceQuizQuestion,
  type QuizAssessment,
  type QuizGenerationConfig,
  type QuizMarksSummary,
} from "@paperforge/shared";
```

### Configuration & Answer-Semantics Schemas (3)

| Exported Schema                | Inferred Type            | Canonical Shape                                                                                                                                                                                                                                                                                                                                                                                              |
| :----------------------------- | :----------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QuizQuestionKindSchema`       | `QuizQuestionKind`       | `"mcq" \| "trueFalse" \| "fillInBlank" \| "shortAnswer"`                                                                                                                                                                                                                                                                                                                                                     |
| `QuizGenerationConfigSchema`   | `QuizGenerationConfig`   | `{ title: NonEmptyString, sourceReferences: SourceReferenceList (min 1), questionCounts: { mcq?: PosSafeInt, trueFalse?: PosSafeInt, fillInBlank?: PosSafeInt, shortAnswer?: PosSafeInt } (>= 1 defined), cognitiveLevels?: CognitiveLevel[] (min 1, unique), targetDifficulty?: DifficultyLevel, topicFocus?: NonEmptyString, defaultMarksHundredths?: MarkUnits, shortAnswerMarksHundredths?: MarkUnits }` |
| `QuizTextMatchingPolicySchema` | `QuizTextMatchingPolicy` | `{ caseSensitive: boolean, trimWhitespace: boolean }`                                                                                                                                                                                                                                                                                                                                                        |

### Typed Quiz Question & Assessment Schemas (9)

| Exported Schema                 | Inferred Type             | Canonical Shape                                                                                                                                                                                                                                                                                                                                                                                          |
| :------------------------------ | :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QuizMcqOptionSchema`           | `QuizMcqOption`           | `{ id: UUIDv4, content: PortableContent }`                                                                                                                                                                                                                                                                                                                                                               |
| `QuizMcqQuestionSchema`         | `QuizMcqQuestion`         | Extends `GradedQuestionBaseSchema` with `{ kind: "mcq", options: QuizMcqOption[] (min 2), correctOptionId: UUIDv4, explanation: PortableContent }`                                                                                                                                                                                                                                                       |
| `QuizTrueFalseQuestionSchema`   | `QuizTrueFalseQuestion`   | Extends `GradedQuestionBaseSchema` with `{ kind: "trueFalse", correctAnswer: boolean, explanation: PortableContent }`                                                                                                                                                                                                                                                                                    |
| `QuizFillInBlankPromptSchema`   | `QuizFillInBlankPrompt`   | `{ before: InlineNode[], after: InlineNode[] }` (combined `before` + `after` must contain at least one meaningful non-whitespace text or inline-math node)                                                                                                                                                                                                                                               |
| `QuizFillInBlankQuestionSchema` | `QuizFillInBlankQuestion` | Direct strict composition (no `prompt` field): `{ id: UUIDv4, kind: "fillInBlank", context?: PortableContent, blankSentence: QuizFillInBlankPrompt, acceptedAnswers: NonEmptyString[] (min 1), matchingPolicy: QuizTextMatchingPolicy, sourceReferences: SourceReferenceList, cognitiveLevel?: CognitiveLevel, difficulty?: DifficultyLevel, marksHundredths: MarkUnits, explanation: PortableContent }` |
| `QuizShortAnswerResponseSchema` | `QuizShortAnswerResponse` | Discriminated on `mode`: `{ mode: "exact", acceptedAnswers: NonEmptyString[] (min 1), matchingPolicy: QuizTextMatchingPolicy } \| { mode: "modelAnswer", modelAnswer: PortableContent, guidance?: PortableContent }`                                                                                                                                                                                     |
| `QuizShortAnswerQuestionSchema` | `QuizShortAnswerQuestion` | Extends `GradedQuestionBaseSchema` with `{ kind: "shortAnswer", answer: QuizShortAnswerResponse, explanation: PortableContent }`                                                                                                                                                                                                                                                                         |
| `QuizQuestionSchema`            | `QuizQuestion`            | Discriminated union on `kind`: `QuizMcqQuestion \| QuizTrueFalseQuestion \| QuizFillInBlankQuestion \| QuizShortAnswerQuestion`                                                                                                                                                                                                                                                                          |
| `QuizAssessmentSchema`          | `QuizAssessment`          | Extends `AssessmentBaseSchema` with `{ kind: "quiz", questions: QuizQuestion[] (min 1) }`                                                                                                                                                                                                                                                                                                                |

## 3. Four Supported Question Kinds & Flat Ordering

`QuizAssessment.questions` is a **flat, non-empty ordered array** (`QUIZ-INV-03`). Quizzes intentionally omit examination sections, nested subquestions, blueprints, and answering-choice policies. Display numbering (`1`, `2`, `3`, ...) and MCQ option labels (`A`, `B`, `C`, `D`) are derived from array order by future UI and export layers rather than persisted as identities.

### 3.1 Multiple-Choice (`kind: "mcq"`, `QUIZ-INV-06`)

- Single-correct-answer only (`correctOptionId`, never an array of correct IDs).
- `options` requires **at least 2** `QuizMcqOption` items (4 is a common educator generation default, not a hard schema limit — 2, 3, 4, 5, or more options are valid so educators can add/remove distractors freely).
- Option IDs must be valid UUID v4s unique case-insensitively within the question, distinct from the owning question ID, and globally unique across the enclosing `QuizAssessment`.
- `correctOptionId` must resolve case-insensitively to one of the owning question's `options[*].id`, while preserving exact original UUID spelling.
- Semantic or textual duplicate option content is not rejected automatically (educator/UI concern).

#### Example — Reordering MCQ Options Without Changing the Correct Answer

```ts
// Original order (Scenario A, Q1): correctOptionId points to option index 1 (displayed label B: "Queue")
const originalOptions = [
  { id: "ab100000-000a-4a11-aa11-0000000000b1", content: stackContent }, // A
  { id: "ab100000-000a-4a11-ba11-0000000000b2", content: queueContent }, // B (correct)
  { id: "ab100000-000a-4a11-8a11-0000000000b3", content: binaryHeapContent }, // C
  { id: "ab100000-000a-4a11-9a11-0000000000b4", content: trieContent }, // D
];
// Reordered (Scenario B, Q1): options become [Binary heap, Stack, Trie, Queue].
// "Queue" moves from index 1 (label B) to index 3 (label D), yet correctOptionId remains
// "ab100000-000a-4a11-ba11-0000000000b2" and still identifies "Queue" by stable UUID.
```

### 3.2 True / False (`kind: "trueFalse"`, `QUIZ-INV-07`)

- `correctAnswer` is a strict JavaScript `boolean` (`true` or `false`). String (`"true"`/`"false"`), numeric (`1`/`0`), and `null` coercions are rejected.
- Must not store synthetic `options` arrays.

### 3.3 Fill-in-the-Blank (`kind: "fillInBlank"`, `QUIZ-INV-08`)

- Represents **exactly one structural blank** via `blankSentence: { before: InlineNode[], after: InlineNode[] }` (`QuizFillInBlankPromptSchema`), reusing accepted `PF-02.3` `InlineNodeSchema` (`text` with optional `bold`/`italic` marks, and `inlineMath` LaTeX).
- Optional multi-block `context?: PortableContent` supports setup paragraphs, lists, or block formulas preceding the blank sentence.
- **No `prompt` field**: `QuizFillInBlankQuestionSchema` composes shared fields directly instead of extending `GradedQuestionBaseSchema` so there is never an ambiguous second prompt alongside `blankSentence`. Supplying `prompt` is rejected by strict validation.
- Both `before` and `after` arrays are required (either may be empty for leading or trailing blanks), and the combined `before` + `after` nodes must contain at least one meaningful non-whitespace text node or inline-math node — even when `context` is supplied.
- Literal underscores (`__init__`, `_____`) or template-like text (`{{blank}}`) inside `text` nodes remain ordinary text and never create additional structural blanks.

#### Example — Leading, Middle, and Trailing Blank Placement

```ts
// Leading blank: [blank] is a FIFO data structure.
const leading = { before: [], after: [{ type: "text", text: " is a FIFO data structure." }] };

// Middle blank (Scenario D): In-order traversal of a BST visits keys in [blank] order.
const middle = {
  before: [{ type: "text", text: "In-order traversal of a BST visits keys in " }],
  after: [{ type: "text", text: " order." }],
};

// Trailing blank: A FIFO data structure is called a [blank]
const trailing = {
  before: [{ type: "text", text: "A FIFO data structure is called a " }],
  after: [],
};
```

### 3.4 Short-Answer (`kind: "shortAnswer"`, `QUIZ-INV-08`)

`QuizShortAnswerResponseSchema` explicitly distinguishes two incompatible answer modes via discriminator `mode`:

- **`mode: "exact"`**: Literal short answers with `{ acceptedAnswers: string[] (min 1), matchingPolicy: QuizTextMatchingPolicy }`, sharing the exact same comparison and duplicate-detection rules as `fillInBlank`.
- **`mode: "modelAnswer"`**: Conceptual educator-reviewed responses with `{ modelAnswer: PortableContent, guidance?: PortableContent }` (optional holistic educator marking guidance, never empty when supplied).

Mixing fields across modes (e.g., `modelAnswer` inside `"exact"` or `acceptedAnswers` inside `"modelAnswer"`) is rejected by strict object validation.

#### Example — Exact vs. Model-Answer Short Questions

```ts
// Exact mode (Scenario G, Q4): literal expected term(s) with explicit matching policy
const exactAnswer = {
  mode: "exact" as const,
  acceptedAnswers: ["stack", "call stack"],
  matchingPolicy: { caseSensitive: false, trimWhitespace: true },
};

// Model-answer mode (Scenario F, Q1): rich prose/math answer + optional educator grading guidance
const modelAnswer = {
  mode: "modelAnswer" as const,
  modelAnswer: {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Balanced height..." }] }],
  },
  guidance: {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text: "Award marks for..." }] }],
  },
};
```

## 4. Exact-Text Matching Policy & Literal Answer Preservation

Both `QuizFillInBlankQuestionSchema` and the `"exact"` branch of `QuizShortAnswerResponseSchema` reuse the same private exact-text comparison semantics (`QUIZ-INV-08`):

- **Required explicit policy**: `matchingPolicy: { caseSensitive: boolean, trimWhitespace: boolean }` (strict booleans, no implicit defaults).
- **Deterministic comparison key algorithm** (for uniqueness validation):
  1. `prepared = matchingPolicy.trimWhitespace ? raw.trim() : raw`
  2. `key = matchingPolicy.caseSensitive ? prepared : prepared.toLowerCase()`
  3. Exact JavaScript string equality (`Set<string>`) detects duplicates under the active policy.
- **Explicit boundaries**:
  - **No internal whitespace collapsing**: `"binary tree"` and `"binary  tree"` remain distinct regardless of `trimWhitespace`.
  - **No Unicode normalization**: NFC `"caf\u00E9"` and NFD `"cafe\u0301"` remain distinct under JavaScript string equality; non-ASCII lowercasing follows standard JavaScript `String.prototype.toLowerCase()` (e.g., `"CAF\u00C9"` and `"caf\u00E9"` collide when `caseSensitive: false`).
  - **Literal character preservation**: Stored `acceptedAnswers` strings and their ordering are preserved verbatim without trimming, lowercasing, regex parsing, or wildcard interpretation. Asterisks (`*`), backslashes (`\`), braces (`{}`), quotes, and punctuation are strictly literal characters.
  - **Non-whitespace strings**: Every accepted answer must contain at least one non-whitespace character (`raw.trim().length > 0`), and `acceptedAnswers` must be non-empty (`min(1)`).
  - **Authoring semantics only**: Defining `matchingPolicy` establishes domain semantics and duplicate rejection; no student-response evaluation engine is implemented.

#### Example — Comparison Keys and Literal Special-Character Answers

| Stored Answers                    | `caseSensitive` | `trimWhitespace` | Comparison Keys                          | Schema Result |
| :-------------------------------- | :-------------- | :--------------- | :--------------------------------------- | :------------ |
| `["Queue", "queue"]`              | `false`         | `true`           | `"queue"`, `"queue"`                     | **Rejected**  |
| `["Queue", "queue"]`              | `true`          | `true`           | `"Queue"`, `"queue"`                     | **Accepted**  |
| `["Queue", " Queue "]`            | `true`          | `true`           | `"Queue"`, `"Queue"`                     | **Rejected**  |
| `["Queue", " Queue "]`            | `true`          | `false`          | `"Queue"`, `" Queue "`                   | **Accepted**  |
| `["binary tree", "binary  tree"]` | `false`         | `true`           | `"binary tree"`, `"binary  tree"`        | **Accepted**  |
| `["O(n*log n)", "O(n log n)"]`    | `false`         | `true`           | `"o(n*log n)"`, `"o(n log n)"`           | **Accepted**  |
| `["\\frac{1}{2}", "1/2"]`         | `true`          | `true`           | `"\\frac{1}{2}"`, `"1/2"`                | **Accepted**  |
| `["caf\u00E9", "cafe\u0301"]`     | `false`         | `true`           | `"caf\u00E9"`, `"cafe\u0301"` (distinct) | **Accepted**  |

## 5. Required Explanations, Identities, and Source-Reference Boundaries

- **Required explanations (`QUIZ-INV-04`)**: Every quiz question — across all four kinds and both short-answer modes — requires a meaningful `explanation: PortableContent` independent of `correctOptionId`, `correctAnswer`, `acceptedAnswers`, or `modelAnswer`.
- **Stable identities (`QUIZ-INV-01`, `QUIZ-INV-02`)**: All owned IDs (quiz root `id`, every `questions[*].id`, and every MCQ `options[*].id`) and reference IDs (`correctOptionId`, `SourceReference.documentId`) must be valid RFC 4122 / RFC 9562 **UUID v4** values. Original hexadecimal casing is preserved verbatim, while all uniqueness and resolution checks compare lowercase-normalized UUIDs. Owned IDs must be **globally unique** across the entire `QuizAssessment` (preventing root/question, root/option, question/question, question/option, and cross-MCQ option/option collisions).
- **Source-reference boundaries**:
  - `QuizGenerationConfig.sourceReferences` requires **at least 1** deduplicated `SourceReference` (source-based generation requires at least one source).
  - `QuizAssessment.sourceReferences` and per-question `questions[*].sourceReferences` reuse `SourceReferenceListSchema` (`PF-02.3`): both require an **explicit** `sourceReferences` array (omitted or explicitly `undefined` arrays are rejected), which may be empty (`[]`) when no source associations are available so educator-created or heavily edited quizzes remain valid after source edits or removals.
  - Snapshot reference resolution uses `sourceReferenceResolves(reference, document)` (`PF-02.2`), which checks case-insensitive UUID equality of `reference.documentId` against `document.id` and, when `reference.segmentId` is present, checks that a matching segment exists in `document.segments` (a referenced segment may lack a `locator` and still resolve). Reference resolution does **not** establish locator existence, physical page or slide accuracy, actual extraction usability, source availability outside the supplied snapshot, or factual grounding.

## 6. Effective Default Marks & Exact Aggregate Arithmetic

All quiz mark allocations reuse `MarkUnitsSchema` (`100` hundredths = `1` mark, positive safe integers only; zero or negative marks rejected) and compute aggregates using exact `BigInt` arithmetic checked against `BigInt(Number.MAX_SAFE_INTEGER)` (`9007199254740991n`) before converting back to `number` (`QUIZ-INV-05`, `QUIZ-INV-09`). No `BigInt` values are returned.

- **Effective default mark on `QuizGenerationConfig`**:
  - When `defaultMarksHundredths` is omitted or explicitly `undefined`, its effective default is `MARK_UNITS_PER_MARK` (`100` hundredths = `1` mark).
  - `shortAnswerMarksHundredths` (issue #57, Module 2 and Module 3 owner review pending) sets the marks of each `shortAnswer` question. Omit it to use the default marks. Configurations saved before it existed stay valid. `quizQuestionMarks(config, kind)` returns the marks each question of a kind should have.
  - `QuizGenerationConfigSchema` does **not** use Zod `.default(100)` — parsing never silently mutates input objects or inserts omitted properties.
  - `BigInt` validation verifies both:
    - `sum(defined questionCounts) <= 9007199254740991n` (e.g., `9007199254740990 + 1` passes with `defaultMarksHundredths: 1`; `9007199254740990 + 2` fails).
    - `sum(questionCounts[kind] * quizQuestionMarks(config, kind)) <= 9007199254740991n` (e.g., with omitted `100`-unit default, `90071992547409 * 100 = 9007199254740900` passes; `90071992547410 * 100 = 9007199254741000` fails).
- **Assessment aggregate mark validation**: `QuizAssessmentSchema` enforces `sum(questions[*].marksHundredths) <= 9007199254740991n` (e.g., `9007199254740990 + 1` passes; `+ 2` fails).

#### Example — Valid Configuration Using Omitted One-Mark Default

```ts
const config: QuizGenerationConfig = {
  title: "Module 2 Uniform Formative Quiz",
  sourceReferences: [{ documentId: "11111111-1111-4111-8111-111111111111" }],
  questionCounts: { mcq: 1, trueFalse: 1, fillInBlank: 1, shortAnswer: 2 },
  cognitiveLevels: ["remember", "understand", "apply", "analyze"],
  targetDifficulty: "medium",
  // defaultMarksHundredths intentionally omitted -> effective default is 100 (1 mark per item; 500 total)
};
```

## 7. Public Deterministic Utilities

### 7.1 `calculateQuizAssessmentMarks(assessment: QuizAssessment): QuizMarksSummary`

```ts
type QuizMarksSummary = {
  totalMarksHundredths: number;
  questionCount: number;
  questions: Array<{
    questionId: string;
    marksHundredths: number;
  }>;
};
```

- Accumulates `totalMarksHundredths` via `BigInt` without mutating `assessment`, returning standard `number` values in canonical question array order, preserving exact original `questionId` spelling, and excluding MCQ option IDs.
- Throws a defensive `RangeError` if an unvalidated overflowing object is forced past TypeScript.

### 7.2 `checkQuizGenerationConformity(assessment: QuizAssessment, config: QuizGenerationConfig): QuizGenerationConformityResult` (`QUIZ-INV-10`)

```ts
type QuizGenerationConformityIssueCode =
  | "QUESTION_TYPE_COUNT_MISMATCH"
  | "UNREQUESTED_QUESTION_TYPE"
  | "COGNITIVE_LEVEL_NOT_REQUESTED"
  | "DEFAULT_MARKS_MISMATCH";

type QuizGenerationConformityIssue = {
  code: QuizGenerationConformityIssueCode;
  path: string;
  message: string;
};

type QuizGenerationConformityResult =
  { conforms: true; issues: [] } | { conforms: false; issues: QuizGenerationConformityIssue[] };
```

Deterministic checks (in order):

1. **Per-type counts (`questionCounts.{kind}`)**: For each defined positive count in `config.questionCounts` (canonical kind order: `mcq`, `trueFalse`, `fillInBlank`, `shortAnswer`), compares actual count in `assessment.questions` (both `"exact"` and `"modelAnswer"` short-answer questions count under `shortAnswer`). Emits `QUESTION_TYPE_COUNT_MISMATCH` on mismatch.
2. **Unrequested question types (`questions[{i}].kind`)**: Emits `UNREQUESTED_QUESTION_TYPE` for any question whose `kind` was omitted or `undefined` in `config.questionCounts` (without emitting a redundant `QUESTION_TYPE_COUNT_MISMATCH` for that unrequested kind).
3. **Cognitive-level membership (`questions[{i}].cognitiveLevel`)**: When `config.cognitiveLevels` is provided, every question must carry a `cognitiveLevel` that is a member of `config.cognitiveLevels` (missing or disallowed values emit `COGNITIVE_LEVEL_NOT_REQUESTED`; not every configured level needs to appear). When omitted, any optional `cognitiveLevel` is allowed.
4. **Effective default marks (`questions[{i}].marksHundredths`)**: Every question must equal `quizQuestionMarks(config, question.kind)` (`DEFAULT_MARKS_MISMATCH`). That is `shortAnswerMarksHundredths` for short answers when set, otherwise `defaultMarksHundredths ?? 100`, even if the aggregate total happens to match.
5. **Explicitly non-enforced fields**: `title` wording differences, `topicFocus`, advisory `targetDifficulty`, MCQ option count (`>= 2`), and exact vs. model-answer short-answer sub-mode mix do **not** break conformity.

#### Example — Valid Mixed-Allocation Quiz Failing Uniform Generation Conformity (Scenario G)

Scenario G contains 5 valid questions (`1 MCQ = 100`, `1 T/F = 100`, `1 Fill-in-Blank = 150`, `1 Exact Short Answer = 150`, `1 Model-Answer Short Answer = 200`; total = `700` hundredths). It passes `QuizAssessmentSchema.safeParse(...)`, yet `checkQuizGenerationConformity(scenarioG, uniformMixedConfig)` returns `{ conforms: false, issues: [...] }` with three `DEFAULT_MARKS_MISMATCH` issues at `questions[2].marksHundredths`, `questions[3].marksHundredths`, and `questions[4].marksHundredths`. Similarly, Scenario K (educator edits marks, reorders, removes/adds questions, trims an MCQ distractor) remains a completely valid `QuizAssessment` while failing conformity against the original `QuizGenerationConfig`.

### 7.3 `replaceQuizQuestion(assessment, targetQuestionId, replacement, options?): QuizQuestionReplacementResult` (`QUIZ-INV-11`)

```ts
type ReplaceQuizQuestionOptions = {
  config?: QuizGenerationConfig;
};

type QuizQuestionReplacementIssueCode =
  | "INVALID_ASSESSMENT"
  | "INVALID_REPLACEMENT"
  | "INVALID_CONFIG"
  | "INVALID_TARGET_ID"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_QUESTION"
  | "IDENTITY_MISMATCH"
  | "QUESTION_KIND_MISMATCH"
  | "ANSWER_MODE_MISMATCH"
  | "MARKS_MISMATCH"
  | "INVALID_RESULT"
  | "CONFIG_NONCONFORMITY";

type QuizQuestionReplacementIssue = {
  code: QuizQuestionReplacementIssueCode;
  path: string;
  message: string;
};

type QuizQuestionReplacementResult =
  { ok: true; assessment: QuizAssessment } | { ok: false; issues: QuizQuestionReplacementIssue[] };
```

Deterministic validation and execution order:

1. **Input validation**: Validates `assessment` (`INVALID_ASSESSMENT`), `targetQuestionId` as UUID v4 (`INVALID_TARGET_ID`), `replacement` (`INVALID_REPLACEMENT`), and optional `options.config` (`INVALID_CONFIG`).
2. **Target resolution**: Looks up `targetQuestionId` case-insensitively in `assessment.questions`. Rejects quiz root ID and any MCQ option ID with `TARGET_NOT_QUESTION`, and unknown valid UUIDs with `TARGET_NOT_FOUND`.
3. **Preservation rules**: Verifies case-insensitive `replacement.id === targetQuestion.id` (`IDENTITY_MISMATCH`), identical `kind` (`QUESTION_KIND_MISMATCH`), identical `answer.mode` for `shortAnswer` (`ANSWER_MODE_MISMATCH`), and identical `marksHundredths` (`MARKS_MISMATCH`). Retains the original question's exact `id` spelling and array position.
4. **Replaceable fields & optional-property preservation**: Replaces the selected question's content, options (fresh IDs or valid reused IDs from the replaced MCQ), answer, explanation, source references, and optional replaceable fields (`context`, `guidance`, `cognitiveLevel`, `difficulty`) directly from the validated `replacement` (without silently restoring omitted fields from the original target). Clones the assessment using a plain-object deep clone (not JSON stringify/parse) so unrelated questions and quiz metadata preserve both omitted and explicitly `undefined` own properties (`Object.hasOwn`).
5. **Full-result validation & optional conformity**: Validates the complete candidate `QuizAssessment` via `QuizAssessmentSchema.safeParse` (`INVALID_RESULT` — catching cross-question option/question ID collisions or any invariant violation), and if `options.config` is supplied, validates full conformity via `checkQuizGenerationConformity` (`CONFIG_NONCONFORMITY` — rejecting pre-existing or introduced nonconformity).
6. **In-memory atomicity**: Returns either `{ ok: true, assessment }` (preserving question count and total marks) or `{ ok: false, issues }` with zero caller mutation.

#### Example — Successful and Failed Selective Replacement (Scenario L)

- **Success**: Replacing Q1 (`kind: "mcq"`, `100` units) in the conforming uniform quiz with a freshly authored MCQ using an uppercase case-equivalent `id`, new options/prompt/explanation, and `100` units returns `{ ok: true, assessment }` with the original lowercase `id` spelling, total `500` units, question count `5`, intact unrelated questions, and passing conformity.
- **Failure**: Attempting to replace an `"exact"` short-answer question at index `0` with a `"modelAnswer"` short-answer question returns `{ ok: false, issues: [{ code: "ANSWER_MODE_MISMATCH", path: "questions[0].answer.mode", message: "..." }] }` (more generally, `questions[i].answer.mode` where `i` is the selected question's array index) without modifying any input object.

## 8. Quiz Domain Invariant Registry (`QUIZ-INV-01`–`QUIZ-INV-12`)

> Domain validation guarantees structural, referential, and arithmetic integrity only — never factual accuracy, pedagogical quality, student grading behavior, or external Moodle import fidelity.

| ID            | Invariant                                                                                                                  | Enforcement Boundary                                     |
| :------------ | :------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------- |
| `QUIZ-INV-01` | Valid UUID v4 owned and reference identities, with original spelling preserved                                             | Shared schemas                                           |
| `QUIZ-INV-02` | Case-insensitive uniqueness of owned identities across the assessment, questions, and MCQ options                          | Shared schemas                                           |
| `QUIZ-INV-03` | Flat, non-empty ordered question array                                                                                     | Shared schemas                                           |
| `QUIZ-INV-04` | Meaningful required prompts, blank content, answers, and explanations                                                      | Shared schemas                                           |
| `QUIZ-INV-05` | Explicit positive mark allocations and exact safe aggregate arithmetic (`<= Number.MAX_SAFE_INTEGER`)                      | Shared schemas + `calculateQuizAssessmentMarks`          |
| `QUIZ-INV-06` | Valid single-correct MCQ structure (`>= 2` options) and case-insensitive `correctOptionId` resolution                      | Shared schemas                                           |
| `QUIZ-INV-07` | Strict boolean true/false answers (no coercion, no option arrays)                                                          | Shared schemas                                           |
| `QUIZ-INV-08` | Exactly one structural blank, distinct short-answer modes, and explicit duplicate-free literal-text answer semantics       | Shared schemas                                           |
| `QUIZ-INV-09` | Valid source-based generation configuration with safe requested counts and effective marks (`quizQuestionMarks`)           | Shared schemas                                           |
| `QUIZ-INV-10` | Deterministic generation conformity and independent validity after intentional educator editing                            | `checkQuizGenerationConformity` + `QuizAssessmentSchema` |
| `QUIZ-INV-11` | Immutable, atomic selective replacement preserving identity, kind, short-answer mode, marks, position, and unrelated items | `replaceQuizQuestion` + future persistence transactions  |
| `QUIZ-INV-12` | Strict object validation (`z.strictObject`) throughout all quiz contracts                                                  | Shared schemas                                           |

## 9. Representative Synthetic Scenarios (Test-Only Fixtures)

Deterministic, non-confidential synthetic fixtures live strictly under `packages/shared/tests/fixtures/quizzes/` (excluded from `packages/shared/dist/`). None represent actual USM quizzes or genuine teaching materials:

- **Scenario A**: MCQ-only quiz (`4` questions × `100` = `400` units).
- **Scenario B**: Reordered MCQ options from Scenario A (`4` questions, `400` units, preserved `correctOptionId`).
- **Scenario C**: True/False question (`correctAnswer: false`, `100` units).
- **Scenario D**: Single blank with one accepted answer (`["sorted"]`, `100` units).
- **Scenario E**: Single blank with optional `context`, literal special characters, and multiple accepted alternatives (`["O(n*log n)", "O(n log n)"]`, `100` units).
- **Scenario F**: Model-answer short question with `modelAnswer`, optional `guidance`, and `explanation` (`300` units).
- **Scenario G**: Mixed-type canonical quiz (`5` questions: `100 + 100 + 150 + 150 + 200 = 700` units; valid canonical `QuizAssessment`, non-conforming to uniform 1-mark config).
- **Scenario H**: Rich educational content (`3` questions, `400` units; bold/italic, inline/block LaTeX, mathematical options/blanks/answers/explanations, plus a malformed-but-nonblank LaTeX string preserved under `PortableContent`).
- **Scenario I**: Quiz-level and question-level `sourceReferences` resolving against accepted `PF-02.2` synthetic `SourceDocument` fixtures (`2` questions, `200` units).
- **Scenario J**: Fractional hundredths allocations (`50 + 125 + 175 + 150 = 500` units) plus separate safe-integer boundary tests.
- **Scenario K**: Intentional post-generation editing of a conforming quiz (`5` questions, `650` units; valid `QuizAssessment`, fails original generation conformity).
- **Scenario L**: Selective replacement fixtures for all four question kinds and both short-answer modes.
- **Additional Conforming Generation Pairs**: Uniform omitted-default mixed quiz (`5` × `100` = `500` units with `cognitiveLevels`) and custom-default quiz (`2` × `250` = `500` units without `cognitiveLevels`).

## 10. Moodle XML Export Compatibility Considerations (Design Evidence Only)

Canonical quiz semantics are intentionally independent of Moodle XML limitations. Official Moodle documentation researched during `PF-02.5-A` ([Moodle XML format](https://docs.moodle.org/en/Moodle_XML_format), [Short-Answer question type](https://docs.moodle.org/en/Short-Answer_question_type), [Embedded Answers (Cloze) question type](<https://docs.moodle.org/en/Embedded_Answers_(Cloze)_question_type>), [MathJax filter](https://docs.moodle.org/en/MathJax_filter)) informs the following candidate future Module 3 mappings — **no Moodle XML exporter is implemented here, and live Moodle import verification remains open under `DEC-006`**:

| Quiz Variant              | Candidate Future Moodle XML Type                                                         |
| :------------------------ | :--------------------------------------------------------------------------------------- |
| MCQ (`mcq`)               | `multichoice` (`<single>true</single>`)                                                  |
| True/False (`trueFalse`)  | `truefalse`                                                                              |
| Fill-in-the-Blank         | `cloze` (`SHORTANSWER` / `SHORTANSWER_C`) or explicitly disclosed `shortanswer` fallback |
| Exact Short Answer        | `shortanswer` (`<usecase>0</usecase>` or `<usecase>1</usecase>`)                         |
| Model-Answer Short Answer | `essay` with educator grading guidance (`<graderinfo>`)                                  |

Important compatibility boundaries for future Module 3 export adapters:

1. PaperForge `acceptedAnswers` are **literal strings**, never Moodle wildcard expressions.
2. Future Moodle serializers must escape literal `*` (`\*`), `\`, and Cloze metacharacters (`{ } # ~ / " \`) appropriately.
3. Whitespace-preserving matching (`trimWhitespace: false`) may not be faithfully representable by Moodle's standard `shortanswer` trimming behavior and must be disclosed/reported rather than silently dropped.
4. Moodle's server-side Unicode normalization and case-insensitive matching may differ from JavaScript `String.prototype.toLowerCase()`.
5. Cloze sub-question integer weight syntax and `<defaultgrade>` scaling require verification before claiming fractional hundredths mark preservation.
6. `PortableContent` HTML conversion, MathJax/LaTeX delimiters (`\(...\)`, `\[...\]`), XML escaping, and CDATA protection belong strictly to future export adapters.
7. PaperForge UUIDs, `sourceReferences`, and Bloom's cognitive metadata may lack direct native Moodle XML equivalents.
8. `"modelAnswer"` short-answer questions must **never** silently downgrade into automatically graded `"exact"` `shortanswer` items.
9. Any `shortanswer` fallback for `fillInBlank` alters inline blank presentation and must be explicitly reported to the educator.

## 11. Explicit Unsupported Features & Future Responsibilities

- **Explicitly unsupported in `PF-02.5`**: Multi-correct MCQ, multiple blanks per fill-in-the-blank question, regex/wildcard/fuzzy/semantic answer matching, matching/ordering/drag-and-drop/numerical-tolerance question types, quiz sections or nested subquestions, zero-mark items, negative marking, timed/randomized/adaptive quiz sessions, student attempts/submissions/grading, gradebooks, Moodle-specific canonical fields, and the combined `AssessmentSchema` union (`PF-02.8`).
- **Deferred downstream responsibilities**: `SourceDocument` ingestion (`PF-02.7`/Phase 04, `DEC-002`), AI quiz generation and selective regeneration services (`PF-02.7`/Phase 05, `DEC-003`), Module 2 workflow/API/UI and owner alignment (`DEC-005`), SQLite persistence and transaction atomicity (Phase 03, `DEC-001`), Module 3 rich-text/math editing and Moodle XML export (`DEC-006`), slide deck contracts (`PF-02.6`), and canonical `AssessmentSchema` union (`PF-02.8`).
