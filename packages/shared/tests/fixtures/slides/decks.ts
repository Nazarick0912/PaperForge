import type {
  SectionDividerSlide,
  SlideContent,
  SlideDeck,
  SlideSection,
  TitleAndContentSlide,
  TitleSlide,
  TwoColumnSlide,
} from "../../../src/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";
import { SLIDE_FIXTURE_IDS } from "./ids.js";

function simpleParagraphContent(text: string): SlideContent {
  return {
    blocks: [{ type: "paragraph", inlines: [{ type: "text", text }] }],
  };
}

/**
 * Scenario A (Synthetic) — Minimal educational presentation:
 * 1 section, 2 slides (title + titleAndContent), 16:9, academic-clean, empty source references, no outlineId.
 */
export const scenarioAMinimalDeckFixture: SlideDeck = {
  id: SLIDE_FIXTURE_IDS.scenarioA.deckId,
  title: "Synthetic Minimal Data Structures Deck",
  aspectRatio: "16:9",
  theme: "academic-clean",
  sourceReferences: [],
  sections: [
    {
      id: SLIDE_FIXTURE_IDS.scenarioA.sec1Id,
      title: "Overview",
      sourceReferences: [],
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioA.s1Id,
          layout: "title",
          title: "Introduction to Queues",
          subtitle: "First-In, First-Out Linear Structures",
          sourceReferences: [],
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioA.s2Id,
          layout: "titleAndContent",
          title: "Queue Operations",
          body: {
            blocks: [
              {
                type: "unorderedList",
                items: [
                  { inlines: [{ type: "text", text: "Enqueue inserts an item at the rear." }] },
                  { inlines: [{ type: "text", text: "Dequeue removes an item from the front." }] },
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

/**
 * Scenario E (Synthetic) — Structured rich slide content exercising interleaved paragraphs,
 * unordered lists, ordered lists, bold/italic marks, whitespace separators, and Unicode text.
 */
export const scenarioERichContentFixture: SlideContent = {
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
        {
          inlines: [
            { type: "text", text: "Right subtree:", marks: ["bold"] },
            { type: "text", text: " " },
            { type: "text", text: "all keys strictly greater than root." },
          ],
        },
      ],
    },
    {
      type: "orderedList",
      items: [
        {
          inlines: [{ type: "text", text: "Compare search key against the current node key." }],
        },
        {
          inlines: [
            { type: "text", text: "Descend left or right until matched or null is reached." },
          ],
        },
      ],
    },
    {
      type: "paragraph",
      inlines: [
        { type: "text", text: "Key takeaway:", marks: ["bold", "italic"] },
        { type: "text", text: " in-order traversal visits keys in sorted order." },
      ],
    },
  ],
};

/**
 * Scenario C (Synthetic) — Generated conforming deck mapped 1:1 to Scenario B outline:
 * 3 sections, 5 slides, independent deck UUIDs, valid outlineId/outlineSectionId/outlineSlideId.
 */
export const scenarioCConformingDeckFixture: SlideDeck = {
  id: SLIDE_FIXTURE_IDS.scenarioC.deckId,
  title: "Synthetic Binary Search Trees & Balanced Lookups",
  aspectRatio: "16:9",
  theme: "academic-clean",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  outlineId: SLIDE_FIXTURE_IDS.scenarioB.outlineId,
  sections: [
    {
      id: SLIDE_FIXTURE_IDS.scenarioC.sec1Id,
      title: "Introduction",
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readablePdf.documentId,
          segmentId: FIXTURE_IDS.readablePdf.segment1Id,
        },
      ],
      outlineSectionId: SLIDE_FIXTURE_IDS.scenarioB.sec1Id,
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioC.sec1Slide1Id,
          layout: "title",
          title: "Binary Search Trees Overview",
          subtitle: "Week 3 Synthetic Lecture Deck",
          speakerNotes: "Greet the class and outline the three sections.",
          sourceReferences: [],
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec1Slide1Id,
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioC.sec1Slide2Id,
          layout: "titleAndContent",
          title: "Why Ordered Trees Matter",
          body: simpleParagraphContent(
            "Ordered tree structures avoid linear scans when searching dynamic key sets.",
          ),
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment1Id,
            },
          ],
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec1Slide2Id,
        },
      ],
    },
    {
      id: SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
      title: "Core Concepts",
      learningObjectives: [
        "Apply the BST key-ordering invariant during lookup and insertion.",
        "Contrast balanced vs. degenerate tree heights.",
      ],
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readablePdf.documentId,
          segmentId: FIXTURE_IDS.readablePdf.segment2Id,
        },
      ],
      outlineSectionId: SLIDE_FIXTURE_IDS.scenarioB.sec2Id,
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
          layout: "titleAndContent",
          title: "Core BST Operations",
          body: scenarioERichContentFixture,
          speakerNotes: "Trace an example search on the board before showing insertion.",
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment2Id,
            },
          ],
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide1Id,
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide2Id,
          layout: "twoColumn",
          title: "Balanced vs. Unbalanced Trees",
          leftColumn: {
            heading: "Balanced BST",
            content: {
              blocks: [
                {
                  type: "unorderedList",
                  items: [
                    { inlines: [{ type: "text", text: "Height stays proportional to log n." }] },
                    {
                      inlines: [{ type: "text", text: "Predictable O(log n) search and insert." }],
                    },
                  ],
                },
              ],
            },
          },
          rightColumn: {
            heading: "Degenerate Chain",
            content: {
              blocks: [
                {
                  type: "unorderedList",
                  items: [
                    { inlines: [{ type: "text", text: "Sorted insertions create height n." }] },
                    { inlines: [{ type: "text", text: "Lookup degrades to O(n) linear scan." }] },
                  ],
                },
              ],
            },
          },
          speakerNotes: "Highlight sorted input insertion as the classic failure case.",
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment2Id,
            },
          ],
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide2Id,
        },
      ],
    },
    {
      id: SLIDE_FIXTURE_IDS.scenarioC.sec3Id,
      title: "Summary",
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readablePdf.documentId,
          segmentId: FIXTURE_IDS.readablePdf.segment3Id,
        },
      ],
      outlineSectionId: SLIDE_FIXTURE_IDS.scenarioB.sec3Id,
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioC.sec3Slide1Id,
          layout: "titleAndContent",
          title: "Key Takeaways",
          body: {
            blocks: [
              {
                type: "unorderedList",
                items: [
                  { inlines: [{ type: "text", text: "BST invariant guides recursive lookup." }] },
                  {
                    inlines: [{ type: "text", text: "Balance preserves logarithmic efficiency." }],
                  },
                ],
              },
            ],
          },
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment3Id,
            },
          ],
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec3Slide1Id,
        },
      ],
    },
  ],
};

/**
 * Scenario D (Synthetic) — Standalone titleAndContent slide with subtitle and paragraph body.
 */
export const scenarioDTitleAndContentSlideFixture: TitleAndContentSlide = {
  id: SLIDE_FIXTURE_IDS.scenarioD.slideId,
  layout: "titleAndContent",
  title: "Asymptotic Upper Bounds",
  subtitle: "Big-O Notation in Algorithm Analysis",
  body: simpleParagraphContent(
    "Big-O describes an asymptotic upper bound on worst-case growth rate as input size scales.",
  ),
  sourceReferences: [],
};

/**
 * Scenario F (Synthetic) — Themes ("deep-navy"), multiline speaker notes, optional column headings,
 * and all four supported semantic layouts across 2 sections / 4 slides.
 */
export const scenarioFAllLayoutsDeckFixture: SlideDeck = {
  id: SLIDE_FIXTURE_IDS.scenarioF.deckId,
  title: "Synthetic Modular Software Architecture Deck",
  aspectRatio: "16:9",
  theme: "deep-navy",
  sourceReferences: [],
  sections: [
    {
      id: SLIDE_FIXTURE_IDS.scenarioF.sec1Id,
      title: "Architecture Foundations",
      sourceReferences: [],
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioF.s1TitleId,
          layout: "title",
          title: "Modular Monolith Design",
          subtitle: "Cohesive Boundaries in Team Projects",
          speakerNotes: "Opening line.\nPause for questions.\nMention CAT304 modular structure.",
          sourceReferences: [],
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioF.s2ContentId,
          layout: "titleAndContent",
          title: "Explicit Module Boundaries",
          body: simpleParagraphContent(
            "Shared contracts decouple parallel feature teams without requiring distributed services.",
          ),
          speakerNotes:
            "Line 1: Explain single entry point.\nLine 2: Contrast with tight coupling.",
          sourceReferences: [],
        },
      ],
    },
    {
      id: SLIDE_FIXTURE_IDS.scenarioF.sec2Id,
      title: "Trade-off Comparison",
      learningObjectives: ["Compare modular monoliths with microservices for small teams."],
      sourceReferences: [],
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioF.s3DividerId,
          layout: "sectionDivider",
          title: "Part 2: Architectural Trade-offs",
          subtitle: "Evaluating Operational Overhead",
          speakerNotes: "Transition smoothly into the comparison slide.",
          sourceReferences: [],
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioF.s4TwoColId,
          layout: "twoColumn",
          title: "Modular Monolith vs. Microservices",
          leftColumn: {
            heading: "Modular Monolith",
            content: simpleParagraphContent(
              "Single deployable unit with strict internal boundaries.",
            ),
          },
          rightColumn: {
            heading: "Microservices",
            content: simpleParagraphContent(
              "Independent network services with higher ops overhead.",
            ),
          },
          sourceReferences: [],
        },
      ],
    },
  ],
};

/**
 * Scenario G (Synthetic) — 1 section, 2 slides referencing existing PF-02.2 SourceDocument snapshots,
 * including a valid segment without a locator (readableDocxFixture.segments[2]).
 */
export const scenarioGSourcedDeckFixture: SlideDeck = {
  id: SLIDE_FIXTURE_IDS.scenarioG.deckId,
  title: "Synthetic Source-Grounded Teaching Deck",
  aspectRatio: "16:9",
  theme: "slate-minimal",
  sourceReferences: [
    { documentId: FIXTURE_IDS.readablePdf.documentId },
    { documentId: FIXTURE_IDS.readableDocx.documentId },
    { documentId: FIXTURE_IDS.readablePptx.documentId },
  ],
  sections: [
    {
      id: SLIDE_FIXTURE_IDS.scenarioG.sec1Id,
      title: "Syllabus & Course Objectives",
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readableDocx.documentId,
          segmentId: FIXTURE_IDS.readableDocx.segment1Id,
        },
      ],
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioG.s1Id,
          layout: "titleAndContent",
          title: "Tree Concepts From Lecture Notes",
          body: simpleParagraphContent(
            "Summarizes key search tree definitions extracted from Week 3 slides and PDF notes.",
          ),
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment1Id,
            },
            {
              documentId: FIXTURE_IDS.readablePptx.documentId,
              segmentId: FIXTURE_IDS.readablePptx.segment2Id,
            },
          ],
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioG.s2Id,
          layout: "titleAndContent",
          title: "Course Assessment Breakdown",
          body: simpleParagraphContent(
            "Coursework accounts for 40% and the final examination accounts for 60%.",
          ),
          // References readableDocxFixture.segments[2] which intentionally has NO locator
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readableDocx.documentId,
              segmentId: FIXTURE_IDS.readableDocx.segment3Id,
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Scenario H (Synthetic) — Intentional educator editing starting from Scenario C:
 * 3 sections, 5 slides (reordered Section 1 slides, removed Section 2 slide 1, added unassociated slide,
 * and deliberately changed Section 2 slide 2 layout from twoColumn to titleAndContent).
 * Internally valid SlideDeck, yet fails outline conformity against Scenario B.
 */
export const scenarioHIntentionallyEditedDeckFixture: SlideDeck = {
  ...scenarioCConformingDeckFixture,
  theme: "warm-editorial",
  sections: [
    {
      ...scenarioCConformingDeckFixture.sections[0]!,
      // Reordered Section 1 slides
      slides: [
        scenarioCConformingDeckFixture.sections[0]!.slides[1]!,
        scenarioCConformingDeckFixture.sections[0]!.slides[0]!,
      ],
    },
    {
      ...scenarioCConformingDeckFixture.sections[1]!,
      slides: [
        // Deliberately changed layout from twoColumn -> titleAndContent
        {
          id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide2Id,
          layout: "titleAndContent",
          title: "Balanced vs. Unbalanced Trees (Consolidated)",
          body: simpleParagraphContent(
            "Educator merged both comparison columns into one unified summary slide.",
          ),
          sourceReferences: [],
          outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide2Id,
        },
        // Added brand-new unassociated slide (omits outlineSlideId)
        {
          id: SLIDE_FIXTURE_IDS.scenarioH.addedSlideId,
          layout: "sectionDivider",
          title: "Live Classroom Exercise",
          sourceReferences: [],
        },
      ],
    },
    scenarioCConformingDeckFixture.sections[2]!,
  ],
};

/**
 * Scenario I (Synthetic) — Representative replacement slides for all four supported layouts.
 */
export const scenarioIReplacements = {
  titleForScenarioC: {
    id: SLIDE_FIXTURE_IDS.scenarioC.sec1Slide1Id,
    layout: "title",
    title: "Binary Search Trees — Revised Opening",
    subtitle: "Updated Subtitle After Regeneration",
    speakerNotes: "Updated opening speaker notes.",
    sourceReferences: [],
    outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec1Slide1Id,
  } satisfies TitleSlide,

  titleAndContentForScenarioC: {
    id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide1Id,
    layout: "titleAndContent",
    title: "Core BST Operations (Regenerated)",
    body: simpleParagraphContent(
      "Regenerated explanation covering search, insertion, and successor deletion.",
    ),
    speakerNotes: "Updated walkthrough notes.",
    sourceReferences: [
      {
        documentId: FIXTURE_IDS.readablePdf.documentId,
        segmentId: FIXTURE_IDS.readablePdf.segment2Id,
      },
    ],
    outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide1Id,
  } satisfies TitleAndContentSlide,

  twoColumnForScenarioC: {
    id: SLIDE_FIXTURE_IDS.scenarioC.sec2Slide2Id,
    layout: "twoColumn",
    title: "Balanced vs. Skewed Trees (Regenerated)",
    leftColumn: {
      heading: "Self-Balancing Trees",
      content: simpleParagraphContent("Rotations maintain logarithmic height bounds."),
    },
    rightColumn: {
      heading: "Unbalanced Trees",
      content: simpleParagraphContent("Monotonic inserts collapse performance to O(n)."),
    },
    sourceReferences: [],
    outlineSlideId: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide2Id,
  } satisfies TwoColumnSlide,

  sectionDividerForScenarioF: {
    id: SLIDE_FIXTURE_IDS.scenarioF.s3DividerId,
    layout: "sectionDivider",
    title: "Part 2: Revised Architectural Trade-offs",
    subtitle: "Comparing Complexity and Team Velocity",
    sourceReferences: [],
  } satisfies SectionDividerSlide,
} as const;

/**
 * Scenario J (Synthetic) — Complete section replacement for Scenario C's Core Concepts section:
 * updates section title, learning objectives, and both slides while preserving section & slide IDs,
 * order, count, layouts, and outline associations.
 */
export const scenarioJSectionReplacementFixture: SlideSection = {
  id: SLIDE_FIXTURE_IDS.scenarioC.sec2Id,
  title: "Core Concepts — Regenerated Deep Dive",
  learningObjectives: [
    "Trace BST lookup and insertion step by step.",
    "Evaluate how tree balance governs worst-case time complexity.",
  ],
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment2Id,
    },
  ],
  outlineSectionId: SLIDE_FIXTURE_IDS.scenarioB.sec2Id,
  slides: [
    scenarioIReplacements.titleAndContentForScenarioC,
    scenarioIReplacements.twoColumnForScenarioC,
  ],
};

/**
 * Scenario L (Synthetic) — Preview/export compatibility fixture (1 section, 2 slides):
 * exercises literal `<tag>` text, `a < b` comparisons, Unicode symbols, formatted prose,
 * ordered & unordered lists, and plain multiline speaker notes.
 */
export const scenarioLCompatibilityDeckFixture: SlideDeck = {
  id: SLIDE_FIXTURE_IDS.scenarioL.deckId,
  title: "Synthetic Preview & PPTX Compatibility Deck",
  aspectRatio: "16:9",
  theme: "warm-editorial",
  sourceReferences: [],
  sections: [
    {
      id: SLIDE_FIXTURE_IDS.scenarioL.sec1Id,
      title: "Literal Text & Structured Lists",
      sourceReferences: [],
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioL.s1Id,
          layout: "titleAndContent",
          title: "Escaping Literal Markup & Comparisons",
          body: {
            blocks: [
              {
                type: "paragraph",
                inlines: [
                  { type: "text", text: "Generic types like " },
                  { type: "text", text: "Array<T>", marks: ["bold"] },
                  {
                    type: "text",
                    text: ", comparisons like a < b && b > 0, and literal <script> strings remain plain text (≤, ≥, Θ).",
                  },
                ],
              },
              {
                type: "unorderedList",
                items: [
                  { inlines: [{ type: "text", text: "HTML preview must escape angle brackets." }] },
                  {
                    inlines: [
                      { type: "text", text: "PPTX XML serialization must escape entities." },
                    ],
                  },
                ],
              },
            ],
          },
          speakerNotes:
            "Remind students: <tag> is displayed literally.\nNever interpreted as HTML.",
          sourceReferences: [],
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioL.s2Id,
          layout: "titleAndContent",
          title: "Ordered Steps With Inline Emphasis",
          body: {
            blocks: [
              {
                type: "orderedList",
                items: [
                  {
                    inlines: [
                      { type: "text", text: "Validate", marks: ["bold"] },
                      { type: "text", text: " canonical deck JSON with Zod." },
                    ],
                  },
                  {
                    inlines: [
                      { type: "text", text: "Render", marks: ["italic"] },
                      { type: "text", text: " preview and PPTX from the exact same model." },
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
