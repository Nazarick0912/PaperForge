# Slide Deck Domain Contract (`PF-02.6`)

> **Status**. The original `PF-02.6` contract passed independent technical review. [ADR-0015](../architecture/decisions/0015-slide-visuals.md) adds optional visuals to the shared format. Other module owners have yet to review the change. Slide Studio can plan, generate, edit, preview and export visuals. [ADR-0016](../architecture/decisions/0016-slide-boxes.md) records the approved box overrides. Only the existing slide roles can have rectangles. [ADR-0017](../architecture/decisions/0017-expanded-slide-visuals.md) adds charts, three diagram structures and the callout layout. Module 4 owner review of that change is pending.

## 1. Independent Slide Domain & Two-Stage Authoring Workflow

PaperForge organizes educational domain models into three independent families (`ADR-0007` Principle 1): **source documents**, **assessments** (exams and quizzes), and **slides**. Slides are **not** assessments: slide contracts do not extend `AssessmentBaseSchema`, `QuestionBaseSchema`, or `GradedQuestionBaseSchema`, and carry zero marks, correct answers, marking guidance, cognitive/difficulty tags, or answering policies.

Module 4 separates three domain concepts supporting a future two-stage outline-first workflow:

1. **`SlideGenerationConfig` (`SlideGenerationConfigSchema`)**: Ephemeral Stage 1 authoring request capturing presentation title, non-empty instructional `sourceReferences` (`min(1)`), optional `topicFocus`, optional `intendedAudience`, optional `learningObjectives` (`min(1)` when supplied), optional `targetSlideCount` (positive safe integer, limited to 100 by the generation service) or `maxSlideCount` (1 to 100, the most slides the outline may have), and optional advisory `preferredTheme`. Carries no entity `id`, AI provider/model/temperature fields, or approval flags.
2. **`SlideOutline` (`SlideOutlineSchema`)**: Structured, educator-editable presentation plan containing ordered non-empty sections (`SlideOutlineSection`, `min(1)`), each containing ordered non-empty planned slides (`SlideOutlineSlide`, `min(1)`), optional section `learningObjectives`, optional planned slide `summary`, optional explicit `layout` constraint, and explicit `sourceReferences` arrays (which may be `[]`). The optional `neededSlideCount` estimates how many slides full coverage would require when the material exceeds the deck limit. The actual count comes from the planned slides.
3. **`SlideDeck` (`SlideDeckSchema`)**: Canonical generated or educator-edited teaching presentation containing explicit `aspectRatio: "16:9"`, explicit controlled `theme: SlideThemeId`, explicit `sourceReferences` (which may be `[]`), optional `outlineId`, an optional single-line `footer` (at most 80 characters) that repeats on every slide, and ordered non-empty sections (`SlideSection`, `min(1)`) owning ordered non-empty slides (`Slide`, `min(1)`).

> **Stage 1 → Stage 2 Handoff Boundary (Amendment 1)**: Passing `SlideOutlineSchema` establishes structural validity only, not educator approval. Future Module 4 orchestration must obtain educator review/confirmation before Stage 2 generation. Future Stage 2 generation receives the educator-confirmed `SlideOutline` and the final selected `SlideThemeId` as separate inputs: the outline determines the intended deck structure (e.g., if initial `targetSlideCount` was `10` and the educator edited the outline to `12` planned slides, Stage 2 generates `12` slides), while the selected theme is stored on the resulting `SlideDeck` (`SlideOutline` itself carries no `theme` field). Initial configuration preferences (`targetSlideCount`, `preferredTheme`, `intendedAudience`) never permanently constrain the generated `SlideDeck`.

Send `targetSlideCount` for an exact length or `maxSlideCount` for a limit. The schema rejects both together. With a limit, the material still decides the length and may need fewer slides. The service rejects an outline over the limit. Omit both for an automatic length. The limit applies to planning only, so the educator can add slides to the outline afterwards.

## 2. Public Exports and Canonical Field Definitions

The slide schemas, inferred types, and three pure utilities live under `packages/shared/src/schemas/slides/`. Import them through `"@paperforge/shared"`. Object schemas reject unknown fields (`SLIDE-INV-12`). Section and slide counts derive from array lengths.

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

### Layout & Slide Schemas (8)

| Exported Schema              | Inferred Type          | Canonical Shape                                                                                                                            |
| :--------------------------- | :--------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| `SlideLayoutKindSchema`      | `SlideLayoutKind`      | `"title" \| "sectionDivider" \| "titleAndContent" \| "twoColumn" \| "callout"`                                                             |
| `SlideColumnSchema`          | `SlideColumn`          | `{ heading?: NonEmptyString, content: SlideContent }`                                                                                      |
| `TitleSlideSchema`           | `TitleSlide`           | Common slide fields (`id`, `title`, `subtitle?`, `speakerNotes?`, `sourceReferences`, `outlineSlideId?`, `boxes?`) + `{ layout: "title" }` |
| `SectionDividerSlideSchema`  | `SectionDividerSlide`  | Common slide fields + `{ layout: "sectionDivider" }`                                                                                       |
| `TitleAndContentSlideSchema` | `TitleAndContentSlide` | Common slide fields + `{ layout: "titleAndContent", body: SlideContent, visual?: SlideVisual }`                                            |
| `TwoColumnSlideSchema`       | `TwoColumnSlide`       | Common slide fields + `{ layout: "twoColumn", leftColumn: SlideColumn, rightColumn: SlideColumn, visual?: SlideVisual }`                   |
| `CalloutSlideSchema`         | `CalloutSlide`         | Common slide fields + `{ layout: "callout", statement: NonEmptyString, explanation?: SlideContent, visual?: SlideVisual }`                 |
| `SlideSchema`                | `Slide`                | Discriminated union on `layout`: `TitleSlide \| SectionDividerSlide \| TitleAndContentSlide \| TwoColumnSlide \| CalloutSlide`             |

### Generation Configuration, Outline & Canonical Deck Schemas (6)

| Exported Schema               | Inferred Type           | Canonical Shape                                                                                                                                                                                                                                |
| :---------------------------- | :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SlideGenerationConfigSchema` | `SlideGenerationConfig` | `{ title: NonEmptyString, sourceReferences: SourceReferenceList (min 1), topicFocus?, intendedAudience?, learningObjectives?: NonEmptyString[] (min 1), targetSlideCount?: PosSafeInt, maxSlideCount?: 1–100, preferredTheme?: SlideThemeId }` |
| `SlideOutlineSlideSchema`     | `SlideOutlineSlide`     | `{ id: UUIDv4, title: NonEmptyString, summary?: NonEmptyString, layout?: SlideLayoutKind, visualSuggestion?: SlideVisualSuggestion, passageSlices?, sourceReferences: SourceReferenceList }`                                                   |
| `SlideOutlineSectionSchema`   | `SlideOutlineSection`   | `{ id: UUIDv4, title: NonEmptyString, learningObjectives?: NonEmptyString[] (min 1), sourceReferences: SourceReferenceList, slides: SlideOutlineSlide[] (min 1) }`                                                                             |
| `SlideOutlineSchema`          | `SlideOutline`          | `{ id: UUIDv4, title: NonEmptyString, intendedAudience?: NonEmptyString, neededSlideCount?: PosSafeInt, sourceReferences: SourceReferenceList, sections: SlideOutlineSection[] (min 1) }`                                                      |
| `SlideSectionSchema`          | `SlideSection`          | `{ id: UUIDv4, title: NonEmptyString, learningObjectives?: NonEmptyString[] (min 1), sourceReferences: SourceReferenceList, outlineSectionId?: UUIDv4, slides: Slide[] (min 1) }`                                                              |
| `SlideDeckSchema`             | `SlideDeck`             | `{ id: UUIDv4, title: NonEmptyString, aspectRatio: "16:9", theme: SlideThemeId, sourceReferences: SourceReferenceList, outlineId?: UUIDv4, footer?: string (1–80, single line), sections: SlideSection[] (min 1) }`                            |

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

### 3.1 Slide visuals

`SlideVisualSchema` validates one optional `visual` on a `titleAndContent`, `twoColumn` or `callout` slide. Title and section slides reject it. `slideVisual(slide)` reads it from any layout, and `layoutHoldsVisual(layout)` says which layouts allow it. A visual never goes inside `SlideContent`. On a `titleAndContent` slide a visual can stand in for the text. `body` is then `{ blocks: [] }` and the visual takes the space below the title. Without a visual, `body` needs at least one block. Each schema below exports its inferred type under the same name without `Schema`.

| Schema               | `kind`    | Fields and limits                                                                                                                                                                                                                                                                                                                     |
| -------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SlideFigureSchema`  | `figure`  | `citation` is a `SourceReference` with both `documentId` and `segmentId` required. `assetId` is a UUID v4 in that document. `altText` allows up to 240 characters.                                                                                                                                                                    |
| `SlideTableSchema`   | `table`   | `header` contains two to five cells. At least one must contain visible text. `rows` contains one to eight rows of the same width. Body cells may be empty. Each cell allows up to 80 characters. Numeric strings keep their exact spelling.                                                                                           |
| `SlideDiagramSchema` | `diagram` | `labels` contains two to eight strings of up to 40 characters each. `links` holds up to 14 links. Each has zero-based `from` and `to` indices into `labels` and an optional `label` of up to 24 characters. Links are arrows unless `directed` is `false`.                                                                            |
| `SlideChartSchema`   | `chart`   | `chartType` is `bar`, `line` or `curve`. `categories` contains two to twelve names of up to 40 characters. `series` contains one to four entries with a unique `name`, one finite number per category in `values`, and `approximate: true` if the source gives estimates. `title` (80), `xLabel` and `yLabel` (40 each) are optional. |
| `SlideMathsSchema`   | `maths`   | `block` is one [portable](./portable-content.md) `blockMath` node with up to 512 characters of LaTeX. Structural validity alone does not guarantee conversion to OMML.                                                                                                                                                                |
| `SlideCodeSchema`    | `code`    | `block` is a shared `CodeBlock` capped at 1,800 UTF-16 units after newline normalization. At 12 pt it must fit in 840 by 372 points, including padding, blank lines and soft wraps.                                                                                                                                                   |

Diagram `structure` selects one directed path (`process`), a tree with one root (`hierarchy`), one closed ring (`cycle`), a path in date order (`timeline`), any connected graph (`network`), or two sides (`comparison`). Every label participates. A ring has as many links as labels. A path or a tree has one fewer. In a comparison the first half of `labels` is the left side, and each link joins the two sides. Dangling, duplicate, and self links fail validation.

`SlideVisualSuggestionSchema` accepts a complete figure reference with alt text or a `kind` of `table`, `chart`, `diagram`, `code`, or `maths` with a `description` of up to 160 characters. An outline row can omit `layout` or set it to any layout that holds a visual when it has a `visualSuggestion`. A retained suggestion calls for such a layout when writing the deck. The lecturer can change or remove it first. The suggestion adds no permanent constraint to `checkSlideOutlineConformity`.

Alt text, labels, and descriptions require nonblank single-line strings. Table cells are single-line text. Limits count UTF-16 code units. Place each visual beside or below its text. If it does not fit, move it whole to a continuation page. Never split or clip it or reduce the font below 12 pt. Block export if it still does not fit. Code uses four-column tabs and a four-column hanging indent for soft wraps. Preserve the original text and reject oversize blocks. Generated tables allow at most 1,100 characters across all cells, including the header. The layout measures every row.

An outline suggestion records intent. The finished slide can omit a visual that fails the evidence or layout checks. This does not change the slide’s outline association. Changing the suggestion invalidates only that row in the browser’s finished-slide cache.

Only figures require a segment in the slide or outline row’s `sourceReferences` at schema validation. Lecturers can enter other visuals without references. Generation must cite segments and check the evidence for every kind. The editor sets optional `citationAdded` to `true` only if it added the segment for the figure. Removing the image drops that reference and preserves pre-existing text citations. Deck and section references then reflect the union of slide references. A figure's citation must match a pair there, ignoring UUID case. Show the slide’s references alongside any visual when present. Only the server can verify ownership, asset availability, and support for the content in the cited passages. See [ADR-0015](../architecture/decisions/0015-slide-visuals.md) for these checks and export failures.

See [ADR-0017](../architecture/decisions/0017-expanded-slide-visuals.md) for how chart values and links are checked, and for the plainer forms that replace a visual that fails.

The new fields are optional without defaults. Absent fields preserve existing decks, outlines, and drafts. Older strict readers reject documents containing any of them.

### 3.2 Slide boxes

All layouts accept an optional `boxes` map of type `SlideBoxes`. Each key is a `SlideBoxRole` present on that slide. The keys are `title`, `subtitle`, `body`, `leftColumn`, `rightColumn`, `statement`, `explanation` and `visual`. Store only changed rectangles. Omit an empty map. Each rectangle contains finite `x`, `y`, `width` and `height` values in points from the top left of a 960 × 540 slide. See [ADR-0016](../architecture/decisions/0016-slide-boxes.md) for limits, page breaks and edit behaviour.

## 4. Semantic Layouts, Aspect Ratio, Controlled Themes & Plain Speaker Notes

- **Discriminated layouts (`SLIDE-INV-06`)**: `"title"` and `"sectionDivider"` carry `title`, optional `subtitle`, optional `speakerNotes`, `sourceReferences`, and optional `outlineSlideId` (rejecting `body`, `leftColumn`, `rightColumn`); `"titleAndContent"` requires `body: SlideContent`, whose `blocks` may be empty only beside a `visual` (rejecting columns); `"twoColumn"` requires `leftColumn` and `rightColumn` (`{ heading?, content: SlideContent }`, rejecting `body`); `"callout"` requires a plain-text `statement` and allows an `explanation: SlideContent`. No deck-level slide placement conventions (such as forcing a title slide at index `0`) are imposed.
- **Explicit `"16:9"` aspect ratio & controlled semantic themes (`SLIDE-INV-07`)**: `SlideDeck` requires explicit `aspectRatio: "16:9"` and one of four semantic `SlideThemeId` identifiers (`"academic-clean"`, `"slate-minimal"`, `"warm-editorial"`, `"deep-navy"`). Module 4 defines the palettes, fonts and default rectangles. Only the lecturer's box overrides enter slide JSON.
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
| `SLIDE-INV-06` | Valid semantic layouts with bounded overrides for existing roles                                                      | `SlideSchema` & its layout schemas                                                         |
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

## 9. Preview and PowerPoint export

The browser preview and PowerPoint export use the same canonical deck and shared `slidePresentation` layout. Academic Clean and Warm Editorial use Times New Roman for headings so digits align with capital letters. Saved decks keep their text and box overrides. Long headings can wrap differently from earlier versions that used Georgia. See the [module specification](../modules/04-slide-generator.md) for the current text export path.

The following links record the original `PF-02.6` design research for PptxGenJS.

- [PptxGenJS GitHub](https://github.com/gitbrent/PptxGenJS) · [Presentation Options](https://gitbrent.github.io/PptxGenJS/docs/usage-pres-options.html) (`LAYOUT_16x9`) · [Text API](https://gitbrent.github.io/PptxGenJS/docs/api-text.html) (`addText` rich runs, `bold`/`italic`, `bullet`, `{ type: "number" }`) · [Speaker Notes](https://gitbrent.github.io/PptxGenJS/docs/speaker-notes.html) (`addNotes(string)`) · [Masters and Placeholders](https://gitbrent.github.io/PptxGenJS/docs/masters.html) (`defineSlideMaster`) · [Saving](https://gitbrent.github.io/PptxGenJS/docs/usage-saving.html) (`write({ outputType: "nodebuffer" })`).

For visuals, [ADR-0015](../architecture/decisions/0015-slide-visuals.md) specifies visible citations, editable native tables, shapes and equations, and verified source images. ADR-0017 adds native charts and link labels. Studio and PowerPoint share the page rectangles and theme. Supply the KaTeX measurement callback for maths. Both outputs use the same MathML validation and show source names and locations in a two-line credit with the visual. Missing images, unsupported equations and overflow block download and identify the slide.

`slideFigures(document)` returns a verified candidate’s asset descriptor, location, reading and segment citation from the ingestion snapshot. Only figures and charts with direct PNG or JPEG links qualify. Exclude unresolved or auxiliary images, flagged omissions and handwriting, and duplicate images. A page render qualifies only when the entire page is one figure or chart. The server separately verifies ownership and stored bytes on save, image retrieval and export.

`tableLayout`, `chartLayout` and `diagramLayout` accept a visual and a `VisualRect` in points. They return the measured layout or `undefined` when the visual needs more room at 12 pt. Retry with a whole continuation page before asking the lecturer to shorten it.

## 10. Historical exclusions from PF-02.6

Excluded from `PF-02.6`: actual `PDF`/`DOCX`/`PPTX` extraction (`DEC-002`), OCR, AI outline/deck/regeneration orchestration (`PF-02.7`/Phase 05, `DEC-003`), `/api/v1/slides` HTTP routes, frontend slide editor & browser preview, concrete theme palettes/fonts, `PptxGenJS` installation & `.pptx` export (`DEC-007`), LaTeX/OMML slide math, images/diagrams/charts/tables/video/animations, arbitrary third-party PPTX reconstruction (`DEF-003`), SQLite persistence & transaction atomicity (Phase 03, `DEC-001`), and the canonical `AssessmentSchema` union (`PF-02.8`).
