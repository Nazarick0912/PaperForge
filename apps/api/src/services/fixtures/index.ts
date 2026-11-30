import type {
  ExamAssessment,
  ExamBlueprint,
  ExamBlueprintCandidate,
  ExamLeafQuestion,
  PortableContent,
  QuizAssessment,
  QuizGenerationConfig,
  QuizQuestion,
  Slide,
  SlideDeck,
  SlideGenerationConfig,
  SlideOutline,
  SlideSection,
  SourceDocument,
} from "@paperforge/shared";

function freezeDeep<T extends Readonly<Record<string, unknown>>>(target: T): T {
  for (const value of Object.values(target)) {
    if (value !== null && typeof value === "object") {
      freezeDeep(value as Readonly<Record<string, unknown>>);
    }
  }
  return Object.freeze(target);
}

/**
 * Deterministic synthetic RFC 4122 / RFC 9562 UUID v4 constants for the backend fixture pack.
 * Every identifier is strictly synthetic (non-confidential demonstration material), disjoint
 * across domain families and entity roles, and recursively frozen at runtime so external
 * mutation cannot alter the factory's deterministic identity basis.
 */
export const SERVICE_FIXTURE_IDS = freezeDeep({
  sources: {
    instructionalDocId: "f0000001-000a-4a01-8a01-0000000000a1",
    instructionalSeg1Id: "f0000001-000a-4a11-9a11-0000000000a1",
    instructionalSeg2Id: "f0000001-000a-4a12-aa12-0000000000a2",
    partialPastPaperDocId: "f0000002-000b-4b01-8b01-0000000000b1",
    partialPastPaperSeg1Id: "f0000002-000b-4b11-9b11-0000000000b1",
    partialPastPaperSeg2Id: "f0000002-000b-4b12-ab12-0000000000b2",
    unusableScanDocId: "f0000003-000c-4c01-8c01-0000000000c1",
  },
  exam: {
    candidateId: "f1000001-000a-4a01-8a01-0000000000a1",
    candidateSectionId: "f1000001-000a-4a11-9a11-0000000000a1",
    candidateSlot1Id: "f1000001-000a-4a21-aa21-0000000000a1",
    candidateSlot2Id: "f1000001-000a-4a22-ba22-0000000000a2",
    blueprintId: "f1100001-000a-4a01-8a01-0000000000a1",
    blueprintSectionId: "f1100001-000a-4a11-9a11-0000000000a1",
    blueprintSlot1Id: "f1100001-000a-4a21-aa21-0000000000a1",
    blueprintSlot2Id: "f1100001-000a-4a22-ba22-0000000000a2",
    assessmentId: "f1200001-000a-4a01-8a01-0000000000a1",
    sectionId: "f1200001-000a-4a11-9a11-0000000000a1",
    question1Id: "f1200001-000a-4a21-aa21-0000000000a1",
    question2Id: "f1200001-000a-4a22-ba22-0000000000a2",
    q2Criterion1Id: "f1200001-000a-4a31-8a31-0000000000a1",
    q2Criterion2Id: "f1200001-000a-4a32-9a32-0000000000a2",
  },
  quiz: {
    assessmentId: "f2000001-000a-4a01-8a01-0000000000a1",
    mcqQuestionId: "f2000001-000a-4a11-9a11-0000000000a1",
    mcqOption1Id: "f2000001-000a-4a21-aa21-0000000000a1",
    mcqOption2Id: "f2000001-000a-4a22-ba22-0000000000a2",
    mcqOption3Id: "f2000001-000a-4a23-8a23-0000000000a3",
    mcqOption4Id: "f2000001-000a-4a24-9a24-0000000000a4",
    trueFalseQuestionId: "f2000001-000a-4a12-aa12-0000000000a2",
    replacementOption1Id: "f2000001-000a-4a31-aa31-0000000000a1",
    replacementOption2Id: "f2000001-000a-4a32-ba32-0000000000a2",
    replacementOption3Id: "f2000001-000a-4a33-8a33-0000000000a3",
    replacementOption4Id: "f2000001-000a-4a34-9a34-0000000000a4",
  },
  slides: {
    outlineId: "f4000001-000a-4a01-8a01-0000000000a1",
    outlineSection1Id: "f4000001-000a-4a11-9a11-0000000000a1",
    outlineSec1Slide1Id: "f4000001-000a-4a21-aa21-0000000000a1",
    outlineSec1Slide2Id: "f4000001-000a-4a22-ba22-0000000000a2",
    outlineSection2Id: "f4000001-000a-4a12-8a12-0000000000a2",
    outlineSec2Slide1Id: "f4000001-000a-4a23-8a23-0000000000a3",
    outlineSec2Slide2Id: "f4000001-000a-4a24-9a24-0000000000a4",
    deckId: "f4100001-000a-4a01-8a01-0000000000a1",
    deckSection1Id: "f4100001-000a-4a11-9a11-0000000000a1",
    deckSec1Slide1Id: "f4100001-000a-4a21-aa21-0000000000a1",
    deckSec1Slide2Id: "f4100001-000a-4a22-ba22-0000000000a2",
    deckSection2Id: "f4100001-000a-4a12-8a12-0000000000a2",
    deckSec2Slide1Id: "f4100001-000a-4a23-8a23-0000000000a3",
    deckSec2Slide2Id: "f4100001-000a-4a24-9a24-0000000000a4",
  },
} as const);

export interface ServiceFixturePack {
  sources: {
    instructional: SourceDocument;
    partialPastPaper: SourceDocument;
    unusableScan: SourceDocument;
  };
  exam: {
    candidate: ExamBlueprintCandidate;
    blueprint: ExamBlueprint;
    assessment: ExamAssessment;
    replacementLeaf: ExamLeafQuestion;
  };
  quiz: {
    config: QuizGenerationConfig;
    assessment: QuizAssessment;
    replacementQuestion: QuizQuestion;
  };
  slides: {
    config: SlideGenerationConfig;
    outline: SlideOutline;
    deck: SlideDeck;
    replacementSlide: Slide;
    replacementSection: SlideSection;
  };
}

function paragraph(text: string): PortableContent {
  return {
    blocks: [
      {
        type: "paragraph",
        inlines: [{ type: "text", text }],
      },
    ],
  };
}

/**
 * Factory returning a fresh, independent, deterministic synthetic fixture pack covering
 * "Introduction to Data Structures — Stacks, Queues and Trees" (15 primary domain objects).
 *
 * All content is synthetic demonstration material and does not represent genuine university
 * course or examination documents. Every call allocates completely independent object graphs.
 */
export function createServiceFixtures(): ServiceFixturePack {
  const { sources: srcIds, exam: examIds, quiz: quizIds, slides: slideIds } = SERVICE_FIXTURE_IDS;

  const instructional: SourceDocument = {
    id: srcIds.instructionalDocId,
    fileName: "Synthetic-DataStructures-StacksQueuesTrees-Notes.pdf",
    format: "pdf",
    status: "ready",
    segments: [
      {
        id: srcIds.instructionalSeg1Id,
        text: "Synthetic Lecture Note — Stacks and Queues: A stack enforces Last-In, First-Out (LIFO) order with O(1) push and pop operations at the top. A queue enforces First-In, First-Out (FIFO) order with O(1) enqueue at the rear and dequeue at the front.",
        locator: {
          kind: "pdf-page",
          pageNumber: 1,
        },
      },
      {
        id: srcIds.instructionalSeg2Id,
        text: "Synthetic Lecture Note — Binary Search Trees: Every node in a binary search tree satisfies left.key < node.key < right.key for distinct keys. In-order traversal outputs keys in ascending sorted order, and balanced trees support O(log n) search and insertion.",
        locator: {
          kind: "pdf-page",
          pageNumber: 2,
        },
      },
    ],
    warnings: [],
  };

  const partialPastPaper: SourceDocument = {
    id: srcIds.partialPastPaperDocId,
    fileName: "Synthetic-DataStructures-PastPaper-Reference.pdf",
    format: "pdf",
    status: "partial",
    segments: [
      {
        id: srcIds.partialPastPaperSeg1Id,
        text: "Synthetic Past Paper Reference — Section A: Answer all questions (Total: 20 marks). Question 1 (8 marks): Linear data structures comparison. Question 2 (12 marks): Binary search tree operations and traversal.",
        locator: {
          kind: "pdf-page",
          pageNumber: 1,
        },
      },
      {
        id: srcIds.partialPastPaperSeg2Id,
        text: "Synthetic Past Paper Reference — Marking Note: Question 2 awards 6 marks for tree construction steps and 6 marks for traversal verification.",
        locator: {
          kind: "pdf-page",
          pageNumber: 2,
        },
      },
    ],
    warnings: [
      {
        code: "OMITTED_VISUAL_CONTENT",
        message:
          "Synthetic sample diagram on page 3 was omitted during text-only extraction and requires educator review.",
        locator: {
          kind: "pdf-page",
          pageNumber: 3,
        },
      },
    ],
  };

  const unusableScan: SourceDocument = {
    id: srcIds.unusableScanDocId,
    fileName: "Synthetic-DataStructures-ScannedHandout-ImageOnly.pdf",
    format: "pdf",
    status: "unusable",
    segments: [],
    warnings: [
      {
        code: "NO_USABLE_TEXT",
        message:
          "Synthetic scanned handout contains no extractable text without OCR and cannot be used for generation.",
      },
    ],
  };

  const candidate: ExamBlueprintCandidate = {
    id: examIds.candidateId,
    title: "Synthetic Data Structures Midterm Blueprint Candidate",
    targetDifficulty: "medium",
    structuralSourceReferences: [
      {
        documentId: srcIds.partialPastPaperDocId,
        segmentId: srcIds.partialPastPaperSeg1Id,
      },
    ],
    statedTotals: [{ marksHundredths: 2000, basis: "required" }],
    sections: [
      {
        id: examIds.candidateSectionId,
        title: "Section A: Core Data Structures",
        instructions: "Answer all questions.",
        answeringPolicy: { mode: "all" },
        targetDifficulty: "medium",
        statedTotals: [{ marksHundredths: 2000, basis: "required" }],
        items: [
          {
            id: examIds.candidateSlot1Id,
            kind: "question",
            marksHundredths: 800,
            cognitiveLevel: "understand",
            difficulty: "easy",
            guidance: "Compare stack LIFO and queue FIFO behavior.",
          },
          {
            id: examIds.candidateSlot2Id,
            kind: "question",
            marksHundredths: 1200,
            cognitiveLevel: "apply",
            difficulty: "medium",
            guidance: "Apply binary search tree insertion and in-order traversal.",
          },
        ],
      },
    ],
    extractionIssues: [
      {
        code: "OTHER_EXTRACTION_ISSUE",
        severity: "warning",
        message:
          "Question 2 references an omitted tree diagram on page 3 of the synthetic past-paper snapshot; verify slot guidance before confirming.",
        targetId: examIds.candidateSlot2Id,
        sourceReference: {
          documentId: srcIds.partialPastPaperDocId,
          segmentId: srcIds.partialPastPaperSeg2Id,
        },
      },
    ],
  };

  const blueprint: ExamBlueprint = {
    id: examIds.blueprintId,
    title: "Synthetic Data Structures Midterm Blueprint",
    targetDifficulty: "medium",
    structuralSourceReferences: [
      {
        documentId: srcIds.partialPastPaperDocId,
        segmentId: srcIds.partialPastPaperSeg1Id,
      },
    ],
    sections: [
      {
        id: examIds.blueprintSectionId,
        title: "Section A: Core Data Structures",
        instructions: "Answer all questions.",
        answeringPolicy: { mode: "all" },
        targetDifficulty: "medium",
        items: [
          {
            id: examIds.blueprintSlot1Id,
            kind: "question",
            marksHundredths: 800,
            cognitiveLevel: "understand",
            difficulty: "easy",
            guidance: "Compare stack LIFO and queue FIFO ordering and core operations.",
          },
          {
            id: examIds.blueprintSlot2Id,
            kind: "question",
            marksHundredths: 1200,
            cognitiveLevel: "apply",
            difficulty: "medium",
            guidance: "Construct a binary search tree and produce its in-order traversal.",
          },
        ],
      },
    ],
  };

  const examAssessment: ExamAssessment = {
    id: examIds.assessmentId,
    kind: "exam",
    blueprintId: examIds.blueprintId,
    title: "Synthetic Data Structures Midterm Examination",
    sourceReferences: [{ documentId: srcIds.instructionalDocId }],
    sections: [
      {
        id: examIds.sectionId,
        blueprintSectionId: examIds.blueprintSectionId,
        title: "Section A: Core Data Structures",
        instructions: paragraph("Answer all questions clearly."),
        answeringPolicy: { mode: "all" },
        items: [
          {
            id: examIds.question1Id,
            kind: "question",
            blueprintSlotId: examIds.blueprintSlot1Id,
            prompt: paragraph(
              "Explain the operational difference between a stack (LIFO) and a queue (FIFO), stating the time complexity of their primary insertion and removal operations.",
            ),
            marksHundredths: 800,
            cognitiveLevel: "understand",
            difficulty: "easy",
            sourceReferences: [
              {
                documentId: srcIds.instructionalDocId,
                segmentId: srcIds.instructionalSeg1Id,
              },
            ],
            marking: {
              mode: "descriptive",
              modelAnswer: paragraph(
                "A stack inserts (push) and removes (pop) elements at the top in LIFO order, while a queue inserts (enqueue) at the rear and removes (dequeue) from the front in FIFO order. All four operations run in O(1) time.",
              ),
              guidance: paragraph(
                "Award 4 marks for accurately distinguishing LIFO and FIFO ordering and 4 marks for identifying push/pop and enqueue/dequeue with O(1) complexity.",
              ),
            },
          },
          {
            id: examIds.question2Id,
            kind: "question",
            blueprintSlotId: examIds.blueprintSlot2Id,
            prompt: paragraph(
              "Insert the keys 15, 10, 20, 8, and 12 into an initially empty binary search tree and write the resulting in-order traversal sequence.",
            ),
            marksHundredths: 1200,
            cognitiveLevel: "apply",
            difficulty: "medium",
            sourceReferences: [
              {
                documentId: srcIds.instructionalDocId,
                segmentId: srcIds.instructionalSeg2Id,
              },
            ],
            marking: {
              mode: "criteria",
              modelAnswer: paragraph(
                "Root is 15; left child is 10 with children 8 (left) and 12 (right); right child is 20. In-order traversal yields: 8, 10, 12, 15, 20.",
              ),
              criteria: [
                {
                  id: examIds.q2Criterion1Id,
                  description: paragraph(
                    "Correct BST placement preserving left.key < node.key < right.key for all five keys.",
                  ),
                  marksHundredths: 600,
                },
                {
                  id: examIds.q2Criterion2Id,
                  description: paragraph(
                    "Accurate ascending in-order traversal sequence (8, 10, 12, 15, 20).",
                  ),
                  marksHundredths: 600,
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const replacementLeaf: ExamLeafQuestion = {
    id: examIds.question1Id,
    kind: "question",
    blueprintSlotId: examIds.blueprintSlot1Id,
    prompt: paragraph(
      "Contrast how a stack and a queue process the sequence of arrivals A, B, C when two removals follow, and explain why each removal runs in O(1) time.",
    ),
    marksHundredths: 800,
    cognitiveLevel: "understand",
    difficulty: "easy",
    sourceReferences: [
      {
        documentId: srcIds.instructionalDocId,
        segmentId: srcIds.instructionalSeg1Id,
      },
    ],
    marking: {
      mode: "descriptive",
      modelAnswer: paragraph(
        "The stack removes C then B (LIFO from the top), whereas the queue removes A then B (FIFO from the front). Both inspect a single maintained boundary pointer in O(1) time.",
      ),
      guidance: paragraph(
        "Award 4 marks for correct removal traces and 4 marks for explaining O(1) top/front access.",
      ),
    },
  };

  const quizConfig: QuizGenerationConfig = {
    title: "Synthetic Data Structures Formative Quiz",
    sourceReferences: [
      {
        documentId: srcIds.instructionalDocId,
        segmentId: srcIds.instructionalSeg1Id,
      },
      {
        documentId: srcIds.instructionalDocId,
        segmentId: srcIds.instructionalSeg2Id,
      },
    ],
    questionCounts: {
      mcq: 1,
      trueFalse: 1,
    },
    cognitiveLevels: ["remember", "understand"],
    targetDifficulty: "easy",
    topicFocus: "Stacks, queues, and binary search tree invariants",
  };

  const quizAssessment: QuizAssessment = {
    id: quizIds.assessmentId,
    kind: "quiz",
    title: "Synthetic Data Structures Formative Quiz",
    sourceReferences: [
      {
        documentId: srcIds.instructionalDocId,
        segmentId: srcIds.instructionalSeg1Id,
      },
      {
        documentId: srcIds.instructionalDocId,
        segmentId: srcIds.instructionalSeg2Id,
      },
    ],
    questions: [
      {
        id: quizIds.mcqQuestionId,
        kind: "mcq",
        prompt: paragraph("Which ordering policy governs removal from a standard queue?"),
        marksHundredths: 100,
        cognitiveLevel: "remember",
        difficulty: "easy",
        sourceReferences: [
          {
            documentId: srcIds.instructionalDocId,
            segmentId: srcIds.instructionalSeg1Id,
          },
        ],
        options: [
          {
            id: quizIds.mcqOption1Id,
            content: paragraph("First-In, First-Out (FIFO)"),
          },
          {
            id: quizIds.mcqOption2Id,
            content: paragraph("Last-In, First-Out (LIFO)"),
          },
          {
            id: quizIds.mcqOption3Id,
            content: paragraph("Sorted key order"),
          },
          {
            id: quizIds.mcqOption4Id,
            content: paragraph("Random selection"),
          },
        ],
        correctOptionId: quizIds.mcqOption1Id,
        explanation: paragraph(
          "A queue enqueues elements at the rear and dequeues them from the front in FIFO order.",
        ),
      },
      {
        id: quizIds.trueFalseQuestionId,
        kind: "trueFalse",
        prompt: paragraph(
          "An in-order traversal of a valid binary search tree visits distinct keys in ascending sorted order.",
        ),
        marksHundredths: 100,
        cognitiveLevel: "understand",
        difficulty: "easy",
        sourceReferences: [
          {
            documentId: srcIds.instructionalDocId,
            segmentId: srcIds.instructionalSeg2Id,
          },
        ],
        correctAnswer: true,
        explanation: paragraph(
          "Because every left subtree holds strictly smaller keys and every right subtree holds strictly larger keys, visiting left-node-right yields ascending order.",
        ),
      },
    ],
  };

  const replacementQuestion: QuizQuestion = {
    id: quizIds.mcqQuestionId,
    kind: "mcq",
    prompt: paragraph("Which operation removes the most recently inserted element from a stack?"),
    marksHundredths: 100,
    cognitiveLevel: "understand",
    difficulty: "easy",
    sourceReferences: [
      {
        documentId: srcIds.instructionalDocId,
        segmentId: srcIds.instructionalSeg1Id,
      },
    ],
    options: [
      {
        id: quizIds.replacementOption1Id,
        content: paragraph("pop"),
      },
      {
        id: quizIds.replacementOption2Id,
        content: paragraph("dequeue"),
      },
      {
        id: quizIds.replacementOption3Id,
        content: paragraph("enqueue"),
      },
      {
        id: quizIds.replacementOption4Id,
        content: paragraph("traverse"),
      },
    ],
    correctOptionId: quizIds.replacementOption1Id,
    explanation: paragraph(
      "Stacks follow LIFO ordering, so pop removes the top element most recently pushed.",
    ),
  };

  const slideConfig: SlideGenerationConfig = {
    title: "Synthetic Data Structures Lecture Deck",
    sourceReferences: [{ documentId: srcIds.instructionalDocId }],
    topicFocus: "Stacks, queues, and binary search trees",
    intendedAudience: "Second-year computer science students",
    learningObjectives: [
      "Distinguish stack LIFO and queue FIFO operations.",
      "Apply the binary search tree ordering invariant.",
    ],
    targetSlideCount: 4,
    preferredTheme: "academic-clean",
  };

  const outline: SlideOutline = {
    id: slideIds.outlineId,
    title: "Synthetic Data Structures Lecture Deck",
    intendedAudience: "Second-year computer science students",
    sourceReferences: [{ documentId: srcIds.instructionalDocId }],
    sections: [
      {
        id: slideIds.outlineSection1Id,
        title: "Linear Data Structures",
        learningObjectives: ["Compare stack LIFO and queue FIFO operations."],
        sourceReferences: [
          {
            documentId: srcIds.instructionalDocId,
            segmentId: srcIds.instructionalSeg1Id,
          },
        ],
        slides: [
          {
            id: slideIds.outlineSec1Slide1Id,
            title: "Introduction to Stacks, Queues, and Trees",
            summary: "Opening lecture overview and scope.",
            layout: "title",
            sourceReferences: [{ documentId: srcIds.instructionalDocId }],
          },
          {
            id: slideIds.outlineSec1Slide2Id,
            title: "Stacks vs. Queues",
            summary: "Side-by-side comparison of LIFO and FIFO operations.",
            layout: "twoColumn",
            sourceReferences: [
              {
                documentId: srcIds.instructionalDocId,
                segmentId: srcIds.instructionalSeg1Id,
              },
            ],
          },
        ],
      },
      {
        id: slideIds.outlineSection2Id,
        title: "Binary Search Trees",
        learningObjectives: ["Explain the BST ordering invariant and in-order traversal."],
        sourceReferences: [
          {
            documentId: srcIds.instructionalDocId,
            segmentId: srcIds.instructionalSeg2Id,
          },
        ],
        slides: [
          {
            id: slideIds.outlineSec2Slide1Id,
            title: "Part 2: Binary Search Trees",
            summary: "Section transition into ordered tree structures.",
            layout: "sectionDivider",
            sourceReferences: [
              {
                documentId: srcIds.instructionalDocId,
                segmentId: srcIds.instructionalSeg2Id,
              },
            ],
          },
          {
            id: slideIds.outlineSec2Slide2Id,
            title: "BST Invariant and Traversal",
            summary: "Ordering property, in-order output, and balanced lookup complexity.",
            layout: "titleAndContent",
            sourceReferences: [
              {
                documentId: srcIds.instructionalDocId,
                segmentId: srcIds.instructionalSeg2Id,
              },
            ],
          },
        ],
      },
    ],
  };

  const deck: SlideDeck = {
    id: slideIds.deckId,
    outlineId: slideIds.outlineId,
    title: "Synthetic Data Structures Lecture Deck",
    aspectRatio: "16:9",
    theme: "academic-clean",
    sourceReferences: [{ documentId: srcIds.instructionalDocId }],
    sections: [
      {
        id: slideIds.deckSection1Id,
        outlineSectionId: slideIds.outlineSection1Id,
        title: "Linear Data Structures",
        learningObjectives: ["Compare stack LIFO and queue FIFO operations."],
        sourceReferences: [
          {
            documentId: srcIds.instructionalDocId,
            segmentId: srcIds.instructionalSeg1Id,
          },
        ],
        slides: [
          {
            id: slideIds.deckSec1Slide1Id,
            outlineSlideId: slideIds.outlineSec1Slide1Id,
            layout: "title",
            title: "Introduction to Stacks, Queues, and Trees",
            subtitle: "Synthetic Data Structures Demonstration Deck",
            speakerNotes: "Introduce linear structures first, then move to binary search trees.",
            sourceReferences: [{ documentId: srcIds.instructionalDocId }],
          },
          {
            id: slideIds.deckSec1Slide2Id,
            outlineSlideId: slideIds.outlineSec1Slide2Id,
            layout: "twoColumn",
            title: "Stacks vs. Queues",
            leftColumn: {
              heading: "Stack (LIFO)",
              content: {
                blocks: [
                  {
                    type: "unorderedList",
                    items: [
                      { inlines: [{ type: "text", text: "Push adds to the top in O(1) time." }] },
                      {
                        inlines: [{ type: "text", text: "Pop removes from the top in O(1) time." }],
                      },
                    ],
                  },
                ],
              },
            },
            rightColumn: {
              heading: "Queue (FIFO)",
              content: {
                blocks: [
                  {
                    type: "unorderedList",
                    items: [
                      {
                        inlines: [
                          { type: "text", text: "Enqueue inserts at the rear in O(1) time." },
                        ],
                      },
                      {
                        inlines: [
                          { type: "text", text: "Dequeue removes from the front in O(1) time." },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
            speakerNotes: "Highlight how both structures restrict access points for O(1) updates.",
            sourceReferences: [
              {
                documentId: srcIds.instructionalDocId,
                segmentId: srcIds.instructionalSeg1Id,
              },
            ],
          },
        ],
      },
      {
        id: slideIds.deckSection2Id,
        outlineSectionId: slideIds.outlineSection2Id,
        title: "Binary Search Trees",
        learningObjectives: ["Explain the BST ordering invariant and in-order traversal."],
        sourceReferences: [
          {
            documentId: srcIds.instructionalDocId,
            segmentId: srcIds.instructionalSeg2Id,
          },
        ],
        slides: [
          {
            id: slideIds.deckSec2Slide1Id,
            outlineSlideId: slideIds.outlineSec2Slide1Id,
            layout: "sectionDivider",
            title: "Part 2: Binary Search Trees",
            subtitle: "Hierarchical Ordered Storage",
            sourceReferences: [
              {
                documentId: srcIds.instructionalDocId,
                segmentId: srcIds.instructionalSeg2Id,
              },
            ],
          },
          {
            id: slideIds.deckSec2Slide2Id,
            outlineSlideId: slideIds.outlineSec2Slide2Id,
            layout: "titleAndContent",
            title: "BST Invariant and Traversal",
            body: {
              blocks: [
                {
                  type: "unorderedList",
                  items: [
                    {
                      inlines: [
                        {
                          type: "text",
                          text: "Ordering invariant: left keys < node key < right keys.",
                        },
                      ],
                    },
                    {
                      inlines: [
                        {
                          type: "text",
                          text: "In-order traversal emits distinct keys in ascending sorted order.",
                        },
                      ],
                    },
                    {
                      inlines: [
                        {
                          type: "text",
                          text: "Balanced BSTs support O(log n) search and insertion.",
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            speakerNotes: "Walk through a 5-key insertion example on the board.",
            sourceReferences: [
              {
                documentId: srcIds.instructionalDocId,
                segmentId: srcIds.instructionalSeg2Id,
              },
            ],
          },
        ],
      },
    ],
  };

  const replacementSlide: Slide = {
    id: slideIds.deckSec1Slide2Id,
    outlineSlideId: slideIds.outlineSec1Slide2Id,
    layout: "twoColumn",
    title: "Comparing Stack and Queue Access Patterns",
    leftColumn: {
      heading: "Stack Operations",
      content: {
        blocks: [
          {
            type: "unorderedList",
            items: [
              { inlines: [{ type: "text", text: "Single top boundary for push and pop." }] },
              { inlines: [{ type: "text", text: "Last item pushed is first removed (LIFO)." }] },
            ],
          },
        ],
      },
    },
    rightColumn: {
      heading: "Queue Operations",
      content: {
        blocks: [
          {
            type: "unorderedList",
            items: [
              { inlines: [{ type: "text", text: "Rear enqueue and front dequeue boundaries." }] },
              { inlines: [{ type: "text", text: "First item enqueued is first removed (FIFO)." }] },
            ],
          },
        ],
      },
    },
    speakerNotes: "Use an arrival sequence A, B, C to illustrate both removal orders.",
    sourceReferences: [
      {
        documentId: srcIds.instructionalDocId,
        segmentId: srcIds.instructionalSeg1Id,
      },
    ],
  };

  const replacementSection: SlideSection = {
    id: slideIds.deckSection2Id,
    outlineSectionId: slideIds.outlineSection2Id,
    title: "Binary Search Trees — Invariants and Complexity",
    learningObjectives: [
      "Verify the binary search tree ordering property.",
      "Predict in-order traversal and balanced lookup complexity.",
    ],
    sourceReferences: [
      {
        documentId: srcIds.instructionalDocId,
        segmentId: srcIds.instructionalSeg2Id,
      },
    ],
    slides: [
      {
        id: slideIds.deckSec2Slide1Id,
        outlineSlideId: slideIds.outlineSec2Slide1Id,
        layout: "sectionDivider",
        title: "Part 2: Ordered Tree Structures",
        subtitle: "Binary Search Tree Foundations",
        sourceReferences: [
          {
            documentId: srcIds.instructionalDocId,
            segmentId: srcIds.instructionalSeg2Id,
          },
        ],
      },
      {
        id: slideIds.deckSec2Slide2Id,
        outlineSlideId: slideIds.outlineSec2Slide2Id,
        layout: "titleAndContent",
        title: "Key Properties of Binary Search Trees",
        body: {
          blocks: [
            {
              type: "paragraph",
              inlines: [
                {
                  type: "text",
                  text: "Every node partitions its subtrees strictly by key order.",
                },
              ],
            },
            {
              type: "orderedList",
              items: [
                {
                  inlines: [{ type: "text", text: "Left subtree keys are strictly smaller." }],
                },
                {
                  inlines: [{ type: "text", text: "Right subtree keys are strictly larger." }],
                },
                {
                  inlines: [
                    {
                      type: "text",
                      text: "Balanced height keeps search and insertion at O(log n).",
                    },
                  ],
                },
              ],
            },
          ],
        },
        speakerNotes: "Emphasize why in-order traversal visits keys in sorted ascending order.",
        sourceReferences: [
          {
            documentId: srcIds.instructionalDocId,
            segmentId: srcIds.instructionalSeg2Id,
          },
        ],
      },
    ],
  };

  return {
    sources: {
      instructional,
      partialPastPaper,
      unusableScan,
    },
    exam: {
      candidate,
      blueprint,
      assessment: examAssessment,
      replacementLeaf,
    },
    quiz: {
      config: quizConfig,
      assessment: quizAssessment,
      replacementQuestion,
    },
    slides: {
      config: slideConfig,
      outline,
      deck,
      replacementSlide,
      replacementSection,
    },
  };
}
