import type { SlideGenerationConfig, SlideOutline } from "../../../src/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";
import { SLIDE_FIXTURE_IDS } from "./ids.js";

/**
 * Valid source-grounded slide generation configuration with advisory preferences.
 */
export const validSlideGenerationConfigFixture: SlideGenerationConfig = {
  title: "Synthetic Binary Search Trees Lecture",
  sourceReferences: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment1Id,
    },
    {
      documentId: FIXTURE_IDS.readableDocx.documentId,
    },
  ],
  topicFocus: "BST invariants, balanced lookups, and traversal complexity",
  intendedAudience: "Second-year undergraduate computer science students",
  learningObjectives: [
    "Explain the binary search tree ordering invariant.",
    "Compare balanced and unbalanced lookup performance.",
  ],
  targetSlideCount: 5,
  preferredTheme: "academic-clean",
};

/**
 * Minimal valid slide generation configuration containing only required fields.
 */
export const minimalSlideGenerationConfigFixture: SlideGenerationConfig = {
  title: "Minimal Synthetic Slide Generation Request",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
};

/**
 * Scenario B (Synthetic) — Multi-section outline:
 * 3 sections, 5 planned slides, 9 globally unique outline-owned identities (root + 3 sections + 5 slides).
 * - Introduction: 2 slides (title + unconstrained)
 * - Core Concepts: 2 slides (learningObjectives present; slide 1 unconstrained, slide 2 explicitly "twoColumn")
 * - Summary: 1 slide (explicit "titleAndContent")
 */
export const scenarioBOutlineFixture: SlideOutline = {
  id: SLIDE_FIXTURE_IDS.scenarioB.outlineId,
  title: "Synthetic Binary Search Trees & Balanced Lookups",
  intendedAudience: "Undergraduate data structures cohort",
  sourceReferences: [{ documentId: FIXTURE_IDS.readablePdf.documentId }],
  sections: [
    {
      id: SLIDE_FIXTURE_IDS.scenarioB.sec1Id,
      title: "Introduction",
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readablePdf.documentId,
          segmentId: FIXTURE_IDS.readablePdf.segment1Id,
        },
      ],
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioB.sec1Slide1Id,
          title: "Binary Search Trees Overview",
          summary: "Open the lecture and state the session focus.",
          layout: "title",
          sourceReferences: [],
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioB.sec1Slide2Id,
          title: "Why Ordered Trees Matter",
          summary: "Motivate logarithmic lookup compared with linear arrays.",
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment1Id,
            },
          ],
        },
      ],
    },
    {
      id: SLIDE_FIXTURE_IDS.scenarioB.sec2Id,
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
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide1Id,
          title: "Core BST Operations",
          summary: "Walk through lookup, insertion, and in-order traversal.",
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment2Id,
            },
          ],
        },
        {
          id: SLIDE_FIXTURE_IDS.scenarioB.sec2Slide2Id,
          title: "Balanced vs. Unbalanced Trees",
          summary: "Compare best-case balanced trees with skewed chains.",
          layout: "twoColumn",
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment2Id,
            },
          ],
        },
      ],
    },
    {
      id: SLIDE_FIXTURE_IDS.scenarioB.sec3Id,
      title: "Summary",
      sourceReferences: [
        {
          documentId: FIXTURE_IDS.readablePdf.documentId,
          segmentId: FIXTURE_IDS.readablePdf.segment3Id,
        },
      ],
      slides: [
        {
          id: SLIDE_FIXTURE_IDS.scenarioB.sec3Slide1Id,
          title: "Key Takeaways",
          layout: "titleAndContent",
          sourceReferences: [
            {
              documentId: FIXTURE_IDS.readablePdf.documentId,
              segmentId: FIXTURE_IDS.readablePdf.segment3Id,
            },
          ],
        },
      ],
    },
  ],
};
