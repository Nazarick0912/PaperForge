# Slide Deck Domain Contract (`PF-02.6`)

> **Status**: Implemented in `@paperforge/shared` (`PF-02.6-C`) and independently technically accepted (`PF-02.6-D`: `ACCEPT WITH NON-BLOCKING OBSERVATIONS`, verified at `1,079` passing tests across `25` files, `105` public runtime exports, and all twelve `SLIDE-INV-01`–`SLIDE-INV-12` invariants; documentation-only observations `OBS-P02-015` through `OBS-P02-018` corrected in this specification during `PF-02.6-F` milestone closure without modifying executable code). Module 4 owner review remains pending; this specification does **not** claim unanimous team sign-off or verified hosted CI / remote publication. Defines runtime-independent slide deck domain schemas (`SlideGenerationConfig`, `SlideOutline`, `SlideDeck`, four semantic `Slide` layouts, and math-free `SlideContent`) and three pure deterministic utilities (`checkSlideOutlineConformity`, `replaceSlide`, `replaceSlideSection`) — actual document extraction, AI generation/regeneration services, HTTP routes, browser presentation preview, concrete theme definitions, persistence, and `PptxGenJS` PPTX export remain unimplemented (see [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md), [`SourceDocument` Contract](./source-document.md), and [`PortableContent` Contract](./portable-content.md)).

## 1. Independent Slide Domain & Two-Stage Authoring Workflow

PaperForge organizes educational domain models into three independent families (`ADR-0007` Principle 1): **source documents**, **assessments** (exams and quizzes), and **slides**. Slides are **not** assessments: slide contracts do not extend `AssessmentBaseSchema`, `QuestionBaseSchema`, or `GradedQuestionBaseSchema`, and carry zero marks, correct answers, marking guidance, cognitive/difficulty tags, or answering policies.

Module 4 separates three domain concepts supporting a future two-stage outline-first workflow:

1. **`SlideGenerationConfig` (`SlideGenerationConfigSchema`)**: Ephemeral Stage 1 authoring request capturing presentation title, non-empty instructional `sourceReferences` (`min(1)`), optional `topicFocus`, optional `intendedAudience`, optional `learningObjectives` (`min(1)` when supplied), optional `targetSlideCount` (positive safe integer, limited to 100 by the generation service), and optional advisory `preferredTheme`. Carries no entity `id`, AI provider/model/temperature fields, or approval flags.
2. **`SlideOutline` (`SlideOutlineSchema`)**: Structured, educator-editable presentation plan containing ordered non-empty sections (`SlideOutlineSection`, `min(1)`), each containing ordered non-empty planned slides (`SlideOutlineSlide`, `min(1)`), optional section `learningObjectives`, optional planned slide `summary`, optional explicit `layout` constraint, and explicit `sourceReferences` arrays (which may be `[]`). The optional `neededSlideCount` estimates how many slides full coverage would require when the material exceeds the deck limit. The actual count comes from the planned slides.
3. **`SlideDeck` (`SlideDeckSchema`)**: Canonical generated or educator-edited teaching presentation containing explicit `aspectRatio: "16:9"`, explicit controlled `theme: SlideThemeId`, explicit `sourceReferences` (which may be `[]`), optional `outlineId`, an optional single-line `footer` (at most 80 characters) that repeats on every slide, and ordered non-empty sections (`SlideSection`, `min(1)`) owning ordered non-empty slides (`Slide`, `min(1)`).

> **Stage 1 → Stage 2 Handoff Boundary (Amendment 1)**: Passing `SlideOutlineSchema` establishes structural validity only, not educator approval. Future Module 4 orchestration must obtain educator review/confirmation before Stage 2 generation. Future Stage 2 generation receives the educator-confirmed `SlideOutline` and the final selected `SlideThemeId` as separate inputs: the outline determines the intended deck structure (e.g., if initial `targetSlideCount` was `10` and the educator edited the outline to `12` planned slides, Stage 2 generates `12` slides), while the selected theme is stored on the resulting `SlideDeck` (`SlideOutline` itself carries no `theme` field). Initial configuration preferences (`targetSlideCount`, `preferredTheme`, `intendedAudience`) never permanently constrain the generated `SlideDeck`.

## 2. Public Exports and Canonical Field Definitions

All **21** public slide Zod schemas, their **21** inferred TypeScript types, **3** pure deterministic utilities, and **11** utility result/issue/options types live under `packages/shared/src/schemas/slides/` and are exported exclusively through the single public `"@paperforge/shared"` entry point (`packages/shared/src/index.ts`). Internal helpers (`SlideBaseSchema`, UUID/cloning/path helpers) remain strictly unexported. Every object schema uses `z.strictObject` and rejects unknown fields (`SLIDE-INV-12`). No slide-count calculator utility is exported because section and slide counts derive directly from array lengths.

```ts
import {
  SlideGenerationConfigSchema,
  SlideOutlineSchema,
  SlideDeckSchema,
  SlideSchema,
  checkSlideOutlineConformity,
  replaceSlide,
  replaceSlideSection,
  type SlideOutline,
  type SlideDeck,
} from "@paperforge/shared";
```

### Presentation Metadata & Structured Content Schemas (8)

| Exported Schema                 | Inferred Type             | Canonical Shape                                                                                          |
| :------------------------------ | :------------------------ | :------------------------------------------------------------------------------------------------------- |
| `SlideAspectRatioSchema`        | `SlideAspectRatio`        | Literal `"16:9"`                                                                                         |
| `SlideThemeIdSchema`            | `SlideThemeId`            | `"academic-clean" \| "slate-minimal" \| "warm-editorial" \| "deep-navy"`                                 |
| `SlideParagraphBlockSchema`     | `SlideParagraphBlock`     | `{ type: "paragraph", inlines: TextInlineNode[] (min 1, >= 1 non-whitespace text node) }`                |
| `SlideListItemSchema`           | `SlideListItem`           | `{ inlines: TextInlineNode[] (min 1, >= 1 non-whitespace text node) }` (flat; no nested blocks)          |
| `SlideUnorderedListBlockSchema` | `SlideUnorderedListBlock` | `{ type: "unorderedList", items: SlideListItem[] (min 1) }`                                              |
| `SlideOrderedListBlockSchema`   | `SlideOrderedListBlock`   | `{ type: "orderedList", items: SlideListItem[] (min 1) }`                                                |
| `SlideContentBlockSchema`       | `SlideContentBlock`       | Discriminated union on `type`: `SlideParagraphBlock \| SlideUnorderedListBlock \| SlideOrderedListBlock` |
| `SlideContentSchema`            | `SlideContent`            | `{ blocks: SlideContentBlock[] (min 1) }`                                                                |

### Layout & Slide Schemas (7)

| Exported Schema              | Inferred Type          | Canonical Shape                                                                                                                  |
| :--------------------------- | :--------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| `SlideLayoutKindSchema`      | `SlideLayoutKind`      | `"title" \| "sectionDivider" \| "titleAndContent" \| "twoColumn"`                                                                |
| `SlideColumnSchema`          | `SlideColumn`          | `{ heading?: NonEmptyString, content: SlideContent }`                                                                            |
| `TitleSlideSchema`           | `TitleSlide`           | Common slide fields (`id`, `title`, `subtitle?`, `speakerNotes?`, `sourceReferences`, `outlineSlideId?`) + `{ layout: "title" }` |
| `SectionDividerSlideSchema`  | `SectionDividerSlide`  | Common slide fields + `{ layout: "sectionDivider" }`                                                                             |
| `TitleAndContentSlideSchema` | `TitleAndContentSlide` | Common slide fields + `{ layout: "titleAndContent", body: SlideContent }`                                                        |
| `TwoColumnSlideSchema`       | `TwoColumnSlide`       | Common slide fields + `{ layout: "twoColumn", leftColumn: SlideColumn, rightColumn: SlideColumn }`                               |
| `SlideSchema`                | `Slide`                | Discriminated union on `layout`: `TitleSlide \| SectionDividerSlide \| TitleAndContentSlide \| TwoColumnSlide`                   |

### Generation Configuration, Outline & Canonical Deck Schemas (6)

| Exported Schema               | Inferred Type           | Canonical Shape                                                                                                                                                                                                         |
| :---------------------------- | :---------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SlideGenerationConfigSchema` | `SlideGenerationConfig` | `{ title: NonEmptyString, sourceReferences: SourceReferenceList (min 1), topicFocus?, intendedAudience?, learningObjectives?: NonEmptyString[] (min 1), targetSlideCount?: PosSafeInt, preferredTheme?: SlideThemeId }` |
| `SlideOutlineSlideSchema`     | `SlideOutlineSlide`     | `{ id: UUIDv4, title: NonEmptyString, summary?: NonEmptyString, layout?: SlideLayoutKind, sourceReferences: SourceReferenceList }`                                                                                      |
| `SlideOutlineSectionSchema`   | `SlideOutlineSection`   | `{ id: UUIDv4, title: NonEmptyString, learningObjectives?: NonEmptyString[] (min 1), sourceReferences: SourceReferenceList, slides: SlideOutlineSlide[] (min 1) }`                                                      |
| `SlideOutlineSchema`          | `SlideOutline`          | `{ id: UUIDv4, title: NonEmptyString, intendedAudience?: NonEmptyString, neededSlideCount?: PosSafeInt, sourceReferences: SourceReferenceList, sections: SlideOutlineSection[] (min 1) }`                               |
| `SlideSectionSchema`          | `SlideSection`          | `{ id: UUIDv4, title: NonEmptyString, learningObjectives?: NonEmptyString[] (min 1), sourceReferences: SourceReferenceList, outlineSectionId?: UUIDv4, slides: Slide[] (min 1) }`                                       |
| `SlideDeckSchema`             | `SlideDeck`             | `{ id: UUIDv4, title: NonEmptyString, aspectRatio: "16:9", theme: SlideThemeId, sourceReferences: SourceReferenceList, outlineId?: UUIDv4, footer?: string (1–80, single line), sections: SlideSection[] (min 1) }`     |

## 3. Structured Math-Free `SlideContent` & `PortableContent` Subset Relationship

`SlideContent` reuses `TextInlineNodeSchema` (`{ type: "text", text: string (min 1), marks?: ("bold" | "italic")[] }`) directly from `PF-02.3` [`PortableContent`](./portable-content.md) without modifying `portable-content.ts` (`SLIDE-INV-05`).

- **Strict structural subset**: By schema construction, every `SlideParagraphBlock`, `SlideUnorderedListBlock`, and `SlideOrderedListBlock` uses the exact same block discriminators and flat `ListItem`/`TextInlineNode` structures as `PortableContent`, while excluding `inlineMath` and `blockMath`. Therefore every valid `SlideContent` value is structurally valid under `PortableContentSchema`, whereas `PortableContent` math blocks/inlines are **explicitly rejected** by `SlideContentSchema` (no silent stripping).
- **Explicitly rejected structured content**: `inlineMath`, `blockMath`, nested lists, raw HTML nodes, images, tables, charts, code blocks, hyperlinks, arbitrary inline styles, coordinates, shapes, and animations.
- **Literal text preservation & no arbitrary character caps**: Literal strings such as `"Array<T>"`, `"a < b && b > 0"`, `"<script>"`, or Unicode (`≤`, `≥`, `Θ`) remain ordinary plain text preserved verbatim; future browser and PPTX adapters must escape them safely. Long meaningful prose is structurally valid; visual overflow belongs to future renderer/exporter diagnostics.

#### Example — Paragraph & Formatted Lists (Scenario E, Fixture-Derived)

```ts
// From packages/shared/tests/fixtures/slides/decks.ts (scenarioERichContentFixture)
const content: SlideContent = {
  blocks: [
    {
      type: "paragraph",
      inlines: [
        { type: "text", text: "Balanced trees maintain ", marks: ["bold"] },
        { type: "text", text: "logarithmic height " },
        { type: "text", text: "O(log n)", marks: ["italic"] },
        { type: "text", text: " — guaranteeing predictable lookup cost (Θ(log n))." },
      ],
    },
    {
      type: "unorderedList",
      items: [
        {
          inlines: [
            { type: "text", text: "Left subtree:", marks: ["bold"] },
            { type: "text", text: " " },
            { type: "text", text: "all keys strictly smaller than root." },
          ],
        },
      ],
    },
    {
      type: "orderedList",
      items: [
        { inlines: [{ type: "text", text: "Compare search key against the current node key." }] },
      ],
    },
  ],
};
```

## 4. Semantic Layouts, Aspect Ratio, Controlled Themes & Plain Speaker Notes

- **Four discriminated layouts (`SLIDE-INV-06`)**: `"title"` and `"sectionDivider"` carry `title`, optional `subtitle`, optional `speakerNotes`, `sourceReferences`, and optional `outlineSlideId` (rejecting `body`, `leftColumn`, `rightColumn`); `"titleAndContent"` requires `body: SlideContent` (rejecting columns); `"twoColumn"` requires `leftColumn` and `rightColumn` (`{ heading?, content: SlideContent }`, rejecting `body`). No deck-level slide placement conventions (such as forcing a title slide at index `0`) are imposed.
- **Explicit `"16:9"` aspect ratio & controlled semantic themes (`SLIDE-INV-07`)**: `SlideDeck` requires explicit `aspectRatio: "16:9"` and one of four semantic `SlideThemeId` identifiers (`"academic-clean"`, `"slate-minimal"`, `"warm-editorial"`, `"deep-navy"`). Concrete color palettes, font stacks, margins, and layout geometry belong to future Module 4 rendering configuration (`DEC-007`), never canonical slide JSON.
- **Optional plain-text `speakerNotes` (`SLIDE-INV-07`)**: Plain non-whitespace strings preserving newlines and exact text verbatim (omitted when absent; blank strings rejected). Matches `PptxGenJS`'s plain-string `addNotes(string)` API cleanly.

#### Examples — Minimal Deck, All Four Layouts, Explicit Theme/Aspect Ratio & Multiline Notes (Fixture-Derived)

```ts
// Scenario A minimal deck (packages/shared/tests/fixtures/slides/decks.ts)
const minimalDeck = {
  id: "da100000-000a-4a01-8a01-0000000000a1",
  title: "Synthetic Minimal Data Structures Deck",
  aspectRatio: "16:9" as const,
  theme: "academic-clean" as const,
  sourceReferences: [],
  sections: [
    {
      id: "da100000-000a-4a11-9a11-0000000000a1",
      title: "Overview",
      sourceReferences: [],
      slides: [
        {
          id: "da100000-000a-4a21-aa21-0000000000a1",
          layout: "title" as const,
          title: "Introduction to Queues",
          subtitle: "First-In, First-Out Linear Structures",
          sourceReferences: [],
        },
        {
          id: "da100000-000a-4a22-ba22-0000000000a2",
          layout: "titleAndContent" as const,
          title: "Queue Operations",
          body: {
            blocks: [
              {
                type: "unorderedList" as const,
                items: [
                  {
                    inlines: [
                      { type: "text" as const, text: "Enqueue inserts an item at the rear." },
                    ],
                  },
                  {
                    inlines: [
                      { type: "text" as const, text: "Dequeue removes an item from the front." },
                    ],
                  },
                ],
              },
            ],
          },
          sourceReferences: [],
        },
      ],
    },
  ],
};

// Scenario F multiline speaker notes, sectionDivider, and twoColumn (theme: "deep-navy")
const multilineNotes = "Opening line.\nPause for questions.\nMention CAT304 modular structure.";
// sectionDivider: { id: "df600000-000f-4f23-af23-0000000000f3", layout: "sectionDivider", title: "Part 2: Architectural Trade-offs", subtitle: "Evaluating Operational Overhead", ... }
// twoColumn:      { id: "df600000-000f-4f24-bf24-0000000000f4", layout: "twoColumn", title: "Modular Monolith vs. Microservices", leftColumn: { heading: "Modular Monolith", content: ... }, rightColumn: { heading: "Microservices", content: ... }, ... }
```

## 5. Identities, Standalone vs. Root Boundaries, Associations & Source References

- **Stable UUID v4 owned identities (`SLIDE-INV-01`, `SLIDE-INV-02`)**: All owned IDs in a `SlideOutline` (`root + sections + planned slides`) and in a `SlideDeck` (`root + sections + slides`) must be valid RFC 4122 / RFC 9562 UUID v4s, globally unique case-insensitively within their document while preserving original hex casing verbatim. Generated deck IDs are independent of outline IDs so multiple deck drafts can be generated from one outline.
- **Standalone vs. root-dependent validation (Amendment 2)**:
  - Standalone `SlideSchema` (and each layout schema) rejects `slide.outlineSlideId === slide.id` (case-insensitive).
  - Standalone `SlideSectionSchema` enforces intra-section owned-ID uniqueness (`section.id` + `slides[*].id`), unique `outlineSlideId`, `outlineSectionId !== outlineSlideId`, and disjointness between all locally known associations and locally owned IDs (without requiring an unavailable deck root).
  - Complete `SlideDeckSchema` enforces deck-wide owned-ID uniqueness, requires `deck.outlineId` whenever any descendant `outlineSectionId` or `outlineSlideId` is defined, enforces global uniqueness of `outlineSectionId` and `outlineSlideId`, enforces pairwise disjointness across `outlineId` / `outlineSectionId` / `outlineSlideId` in both traversal orders, and ensures all known associations are disjoint from all deck-owned IDs (`SLIDE-INV-09`).
  - A slide inside a section that omits `outlineSectionId` may still carry a valid `outlineSlideId` when `deck.outlineId` is defined (supporting intentional reorganizations).
- **Source-reference requirements & resolution (`SLIDE-INV-08`)**:
  - `SlideGenerationConfig.sourceReferences` requires an explicit **non-empty** deduplicated array (`min(1)`).
  - `SlideOutline`, `SlideOutlineSection`, `SlideOutlineSlide`, `SlideDeck`, `SlideSection`, and every `Slide` require an **explicit** `sourceReferences` array (omitted or explicit `undefined` arrays are rejected), which may be empty (`[]`).
  - Snapshot reference resolution uses accepted `sourceReferenceResolves(reference, document)` (`PF-02.2`), which checks case-insensitive UUID equality of `reference.documentId` against `document.id` and, when `reference.segmentId` is present, checks that a matching segment exists in `document.segments` (a referenced segment may lack a `locator` and still resolve — verified in Scenario G using `readableDocxFixture.segments[2]`). Resolution does **not** establish locator existence, page/slide accuracy, extraction usability, external source availability, or factual grounding.

#### Example — Generation Config, Ordered Outline & Independent Deck Identities (Scenarios B & C, Fixture-Derived)

```ts
// Generation config requires >= 1 source reference (validSlideGenerationConfigFixture)
const config = {
  title: "Synthetic Binary Search Trees Lecture",
  sourceReferences: [
    {
      documentId: "10000000-0000-4000-8000-000000000001",
      segmentId: "10000000-0000-4000-8000-000000000101",
    },
  ],
  targetSlideCount: 5, // advisory only
  preferredTheme: "academic-clean" as const, // advisory only
};

// Scenario B outline root/section/slide IDs (9 unique outline-owned UUIDs):
// outline:  db200000-000b-4b01-8b01-0000000000b1
// sec2:     db200000-000b-4b12-9b12-0000000000b2 ("Core Concepts", learningObjectives present)
// sec2.s2:  db200000-000b-4b24-bb24-0000000000b4 (explicit layout: "twoColumn")
//
// Scenario C conforming deck mints independent deck-owned UUIDs referencing Scenario B:
// deck:     id = dc300000-000c-4c01-8c01-0000000000c1, outlineId        = db200000-000b-4b01-8b01-0000000000b1
// sec2:     id = dc300000-000c-4c12-9c12-0000000000c2, outlineSectionId = db200000-000b-4b12-9b12-0000000000b2
// sec2.s2:  id = dc300000-000c-4c24-bc24-0000000000c4, outlineSlideId   = db200000-000b-4b24-bb24-0000000000b4
```

## 6. Deterministic Utilities

### 6.1 `checkSlideOutlineConformity(deck: SlideDeck, outline: SlideOutline): SlideOutlineConformityResult` (`SLIDE-INV-10`)

```ts
type SlideOutlineConformityIssueCode =
  | "OUTLINE_ID_MISMATCH"
  | "OUTLINE_ENTITY_ID_COLLISION"
  | "SECTION_COUNT_MISMATCH"
  | "SECTION_ASSOCIATION_MISMATCH"
  | "SLIDE_COUNT_MISMATCH"
  | "SLIDE_ASSOCIATION_MISMATCH"
  | "SLIDE_LAYOUT_MISMATCH";

type SlideOutlineConformityIssue = {
  code: SlideOutlineConformityIssueCode;
  path: string;
  message: string;
};
type SlideOutlineConformityResult =
  { conforms: true; issues: [] } | { conforms: false; issues: SlideOutlineConformityIssue[] };
```

Checks root `outlineId` match, absence of deck-owned ID collisions against any outline-owned entity (including unmapped outline entities), ordered section counts and `outlineSectionId` associations, ordered per-section slide counts and `outlineSlideId` associations, and explicit planned `layout` constraints. Never compares title, objective, summary, subtitle, notes wording, theme, or source references.

- **Conforming example (Scenario C vs. B)**: Returns `{ conforms: true, issues: [] }`.
- **Valid intentionally edited nonconforming example (Scenario H vs. B)**: Reordering Section 1 slides (zero-based `sections[0]`), consolidating Section 2's comparison slide from `twoColumn` to `titleAndContent`, and adding unassociated `sectionDivider` slide `da800000-000a-4a81-8a81-0000000000a8` at Section 2, Slide 2 (`sections[1].slides[1]`) produces a valid `SlideDeck` (`SlideDeckSchema.safeParse` succeeds) while `checkSlideOutlineConformity(scenarioH, scenarioB)` returns `{ conforms: false, issues }` with four `SLIDE_ASSOCIATION_MISMATCH` issues (`sections[0].slides[0].outlineSlideId`, `sections[0].slides[1].outlineSlideId`, `sections[1].slides[0].outlineSlideId`, `sections[1].slides[1].outlineSlideId`) and two `SLIDE_LAYOUT_MISMATCH` issues at `sections[0].slides[0].layout` (Section 1, Slide 1: `"titleAndContent"` vs. planned `"title"`) and `sections[1].slides[1].layout` (Section 2, Slide 2: `"sectionDivider"` vs. planned `"twoColumn"`; Scenario B leaves Section 2, Slide 1 at `sections[1].slides[0]` unconstrained).

### 6.2 `replaceSlide(deck, targetSlideId, replacement, options?): SlideReplacementResult` (`SLIDE-INV-11`)

```ts
type ReplaceSlideOptions = { outline?: SlideOutline };
type SlideReplacementIssueCode =
  | "INVALID_DECK"
  | "INVALID_TARGET_ID"
  | "INVALID_REPLACEMENT"
  | "INVALID_OUTLINE"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_SLIDE"
  | "IDENTITY_MISMATCH"
  | "LAYOUT_MISMATCH"
  | "OUTLINE_ASSOCIATION_MISMATCH"
  | "INVALID_RESULT"
  | "OUTLINE_NONCONFORMITY";
type SlideReplacementResult =
  { ok: true; deck: SlideDeck } | { ok: false; issues: SlideReplacementIssue[] };
```

- **Deterministic order**: Validates `deck`, `targetSlideId`, `replacement`, and optional `options.outline` → resolves target slide case-insensitively (`TARGET_NOT_SLIDE` for root/section; `TARGET_NOT_FOUND` for unknown UUID) → checks `IDENTITY_MISMATCH`, `LAYOUT_MISMATCH`, and `OUTLINE_ASSOCIATION_MISMATCH` → clones immutably via plain-object `deepClonePlain` restoring exact original `id` spelling and exact `outlineSlideId` own-property presence (`Object.hasOwn`: omitted remains omitted; explicit `undefined` remains explicit `undefined`, carrying forward `OBS-P02-009`) → runs full `SlideDeckSchema.safeParse` (`INVALID_RESULT`) and optional `checkSlideOutlineConformity` (`OUTLINE_NONCONFORMITY`).
- **Replaceable fields**: `title`, `subtitle`, layout content (`body` or `leftColumn`/`rightColumn`), column `heading`s, `speakerNotes`, `sourceReferences` follow the validated replacement.
- **Example (Scenario I, Fixture-Derived)**: Replacing `dc300000-000c-4c23-ac23-0000000000c3` in Scenario C using uppercase target/replacement IDs returns `{ ok: true, deck }` with original lowercase `id` and `outlineSlideId`, updated body/notes, untouched Sections 1 & 3, and passing outline conformity. Flipping its layout to `"sectionDivider"` returns `{ ok: false, issues: [{ code: "LAYOUT_MISMATCH", path: "sections[1].slides[0].layout", message: "..." }] }` with zero input mutation.

### 6.3 `replaceSlideSection(deck, targetSectionId, replacement, options?): SlideSectionReplacementResult` (`SLIDE-INV-11`)

```ts
type ReplaceSlideSectionOptions = { outline?: SlideOutline };
type SlideSectionReplacementIssueCode =
  | "INVALID_DECK"
  | "INVALID_TARGET_ID"
  | "INVALID_REPLACEMENT"
  | "INVALID_OUTLINE"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_SECTION"
  | "IDENTITY_MISMATCH"
  | "OUTLINE_ASSOCIATION_MISMATCH"
  | "MISSING_SLIDE_IDENTITY"
  | "UNEXPECTED_SLIDE_IDENTITY"
  | "SLIDE_ORDER_MISMATCH"
  | "LAYOUT_MISMATCH"
  | "INVALID_RESULT"
  | "OUTLINE_NONCONFORMITY";
type SlideSectionReplacementResult =
  { ok: true; deck: SlideDeck } | { ok: false; issues: SlideSectionReplacementIssue[] };
```

- **Identity-set matching before order (Amendment 4)**: Validates inputs (`INVALID_REPLACEMENT` catches duplicate slide IDs inside the replacement section) → resolves section (`TARGET_NOT_SECTION` for root/slide) → checks section `id` and `outlineSectionId` → compares case-insensitive slide identity sets first, emitting `MISSING_SLIDE_IDENTITY` and/or `UNEXPECTED_SLIDE_IDENTITY` (both reported when applicable; foreign slide IDs from other sections are rejected here as `UNEXPECTED_SLIDE_IDENTITY`) → evaluates `SLIDE_ORDER_MISMATCH` (`sections[i].slides`) **only** when identity sets match identically → validates matched slide `layout` (`LAYOUT_MISMATCH`) and `outlineSlideId` (`OUTLINE_ASSOCIATION_MISMATCH`) → reconstructs atomically preserving exact original section/slide ID spellings and `Object.hasOwn` presence for `outlineSectionId` and every child `outlineSlideId` → runs full `SlideDeckSchema.safeParse` (`INVALID_RESULT`) and optional `checkSlideOutlineConformity` (`OUTLINE_NONCONFORMITY`).
- **Examples (Scenarios J & K, Fixture-Derived)**:
  - _Success (Scenario J)_: Replacing Scenario C Section 2 (`dc300000-000c-4c12-9c12-0000000000c2`) updates title, `learningObjectives`, and both slides while preserving all IDs, order, count (`2`), layouts, associations, and conformity.
  - _Simultaneous missing & unexpected (Scenario K)_: Supplying `[dc300000-000c-4c23-ac23-0000000000c3, dc300000-000c-4c21-ac21-0000000000c1]` (foreign Section 1 slide) returns both `MISSING_SLIDE_IDENTITY` at `sections[1].slides[1].id` and `UNEXPECTED_SLIDE_IDENTITY` at `sections[1].slides[1].id`, and does **not** emit `SLIDE_ORDER_MISMATCH`.
  - _Reordered replacement (Scenario K)_: Reversing Section 2's two slides returns `{ ok: false, issues: [{ code: "SLIDE_ORDER_MISMATCH", path: "sections[1].slides", message: "..." }] }`.
  - _Preserved explicit `undefined` associations_: When an original section or slide has own property `outlineSectionId: undefined` or `outlineSlideId: undefined`, replacement preserves `Object.hasOwn(..., key) === true` and value `undefined` even if the replacement omitted the key (and vice versa when omitted originally).

### 6.4 Defensive `INVALID_RESULT` Safeguard (Amendment 5)

Both `replaceSlide` and `replaceSlideSection` retain final `SlideDeckSchema.safeParse(candidateDeck)` validation and the `INVALID_RESULT` issue code as a defense-in-depth invariant guard. Under the current approved invariants — because `deck` is pre-validated, `replacement` is pre-validated, all owned IDs (`id`, child slide `id`s) and outline associations (`outlineSectionId`, `outlineSlideId`) must exactly match the original target's already-valid identities and associations, and layouts are preserved — ordinary valid public inputs cannot reach `INVALID_RESULT` (for example, a foreign slide ID from another section is rejected earlier as `UNEXPECTED_SLIDE_IDENTITY`, and an association change is rejected earlier as `OUTLINE_ASSOCIATION_MISMATCH`). The guard is deliberately kept intact without weakening earlier checks or fabricating synthetic failures.

## 7. Slide Domain Invariant Registry (`SLIDE-INV-01`–`SLIDE-INV-12`)

| ID             | Invariant                                                                                                             | Enforcement Boundary                                                                       |
| :------------- | :-------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| `SLIDE-INV-01` | Valid UUID v4 identities with original accepted spelling preserved                                                    | Shared schemas                                                                             |
| `SLIDE-INV-02` | Case-insensitive owned identity uniqueness within outlines and decks, including standalone section boundaries         | `SlideOutlineSchema`, `SlideOutlineSectionSchema`, `SlideDeckSchema`, `SlideSectionSchema` |
| `SLIDE-INV-03` | Ordered, non-empty two-level hierarchy without stored numbering or counts                                             | `SlideOutlineSchema`, `SlideDeckSchema`                                                    |
| `SLIDE-INV-04` | Meaningful required and supplied optional titles, objectives, summaries, notes, and slide content                     | Shared schemas                                                                             |
| `SLIDE-INV-05` | Strict math-free `PortableContent` subset (`paragraph`, `unorderedList`, `orderedList` over `TextInlineNode`)         | `SlideContentSchema` & block schemas                                                       |
| `SLIDE-INV-06` | Valid discriminated semantic layouts without arbitrary geometry                                                       | `SlideSchema` & four layout schemas                                                        |
| `SLIDE-INV-07` | Explicit `"16:9"` aspect ratio, controlled themes, and plain speaker notes                                            | `SlideDeckSchema`, `SlideSchema`                                                           |
| `SLIDE-INV-08` | Non-empty configuration source references (`min 1`) and explicit canonical reference arrays (`[]` allowed)            | `SlideGenerationConfigSchema`, `SourceReferenceListSchema`                                 |
| `SLIDE-INV-09` | Consistent unique optional outline associations disjoint from owned deck identities                                   | `SlideSchema`, `SlideSectionSchema`, `SlideDeckSchema`                                     |
| `SLIDE-INV-10` | Deterministic outline conformity separate from independent canonical deck validity                                    | `checkSlideOutlineConformity` + `SlideDeckSchema`                                          |
| `SLIDE-INV-11` | Immutable atomic slide and section replacement preserving identities, associations, layouts, order, count, & siblings | `replaceSlide`, `replaceSlideSection` + future DB transactions                             |
| `SLIDE-INV-12` | Strict object validation (`z.strictObject`) across all slide contracts                                                | All slide schemas                                                                          |

## 8. Representative Synthetic Scenarios (Test-Only Fixtures)

Deterministic non-confidential fixtures live under `packages/shared/tests/fixtures/slides/` (excluded from `packages/shared/dist/`). None represent real USM teaching materials:

- **Scenario A**: Minimal presentation (`1` section, `2` slides: `title` + `titleAndContent`, `"16:9"`, `"academic-clean"`, `sourceReferences: []`, no `outlineId`).
- **Scenario B**: Multi-section outline (`3` sections, `5` planned slides, `9` unique outline-owned IDs; Intro `2`, Core Concepts `2` with `learningObjectives` and explicit `"twoColumn"`, Summary `1`).
- **Scenario C**: Conforming generated deck mapped 1:1 to Scenario B (`3` sections, `5` slides, independent deck UUIDs; passes `checkSlideOutlineConformity`).
- **Scenario D**: Standalone `titleAndContent` slide with subtitle and paragraph body.
- **Scenario E**: Interleaved paragraphs, unordered list, ordered list, `bold`/`italic` marks, whitespace separators, and Unicode (valid under both `SlideContentSchema` and `PortableContentSchema`).
- **Scenario F**: All four layouts, `"deep-navy"` theme, multiline `speakerNotes`, and optional column headings (`2` sections, `4` slides).
- **Scenario G**: Deck/section/slide `sourceReferences` resolving against accepted `PF-02.2` PDF/DOCX/PPTX snapshots including locator-less `readableDocxFixture.segments[2]` (`1` section, `2` slides).
- **Scenario H**: Intentional educator editing of Scenario C (`3` sections, `5` slides; passes `SlideDeckSchema`, fails `checkSlideOutlineConformity`).
- **Scenario I**: Successful `replaceSlide` fixtures across all four layouts.
- **Scenario J**: Successful `replaceSlideSection` fixture replacing Scenario C's Core Concepts section (`2` slides).
- **Scenario K**: Invalid single-slide and section replacements exercising all reachable rejection paths without mutating frozen inputs.
- **Scenario L**: Preview/export compatibility deck (`1` section, `2` slides) testing literal `<tag>` / `a < b` / Unicode / lists / notes alongside rejected math/HTML/table/geometry payloads.

## 9. Shared Preview & Candidate `PptxGenJS` Export Boundaries (Design Evidence Only)

Future Module 4 browser preview and PPTX export must consume the **same canonical `SlideDeck`** (`SlideDeck -> browser preview` and `SlideDeck -> PPTX exporter`) rather than maintaining diverging content representations. Concrete color palettes, font stacks, margins, layout bounding boxes, slide masters, and non-blocking text-overflow diagnostics live in future rendering configuration (`DEC-007`), not in `@paperforge/shared`.

Official `PptxGenJS` documentation investigated during `PF-02.6-A` (examining documented capabilities associated with `v4.0.1` — **not** finalized or installed, and live PowerPoint/LibreOffice rendering has **not** been verified; `DEC-007` remains open):

- [PptxGenJS GitHub](https://github.com/gitbrent/PptxGenJS) · [Presentation Options](https://gitbrent.github.io/PptxGenJS/docs/usage-pres-options.html) (`LAYOUT_16x9`) · [Text API](https://gitbrent.github.io/PptxGenJS/docs/api-text.html) (`addText` rich runs, `bold`/`italic`, `bullet`, `{ type: "number" }`) · [Speaker Notes](https://gitbrent.github.io/PptxGenJS/docs/speaker-notes.html) (`addNotes(string)`) · [Masters and Placeholders](https://gitbrent.github.io/PptxGenJS/docs/masters.html) (`defineSlideMaster`) · [Saving](https://gitbrent.github.io/PptxGenJS/docs/usage-saving.html) (`write({ outputType: "nodebuffer" })`).

**Important fidelity boundary (Amendment 3)**: Sharing one canonical `SlideDeck` establishes the architectural basis for semantic consistency, but actual semantic preservation, native PowerPoint editability, speaker-note survival, bullet formatting, and cross-view wrapping/overflow behavior remain future verification obligations under `DEC-007`.

## 10. Explicit Exclusions & Deferred Responsibilities

Excluded from `PF-02.6`: actual `PDF`/`DOCX`/`PPTX` extraction (`DEC-002`), OCR, AI outline/deck/regeneration orchestration (`PF-02.7`/Phase 05, `DEC-003`), `/api/v1/slides` HTTP routes, frontend slide editor & browser preview, concrete theme palettes/fonts, `PptxGenJS` installation & `.pptx` export (`DEC-007`), LaTeX/OMML slide math, images/diagrams/charts/tables/video/animations, arbitrary third-party PPTX reconstruction (`DEF-003`), SQLite persistence & transaction atomicity (Phase 03, `DEC-001`), and the canonical `AssessmentSchema` union (`PF-02.8`).
