import type { SourceDocument } from "../../../src/index.js";
import { FIXTURE_IDS } from "./ids.js";

/**
 * Fixture A — Readable PDF: multiple readable segments, valid page locators, ready status, no warnings.
 */
export const readablePdfFixture: SourceDocument = {
  id: FIXTURE_IDS.readablePdf.documentId,
  fileName: "DataStructures-Week03.pdf",
  format: "pdf",
  status: "ready",
  segments: [
    {
      id: FIXTURE_IDS.readablePdf.segment1Id,
      text: "Week 3: Binary Search Trees\nA binary search tree satisfies left.key < node.key < right.key for all distinct keys.",
      locator: {
        kind: "pdf-page",
        pageNumber: 1,
      },
    },
    {
      id: FIXTURE_IDS.readablePdf.segment2Id,
      text: "Balanced search trees guarantee O(log n) lookup, insertion, and deletion time.",
      locator: {
        kind: "pdf-page",
        pageNumber: 2,
      },
    },
    {
      id: FIXTURE_IDS.readablePdf.segment3Id,
      text: "In-order traversal visits keys in non-decreasing sorted order: T(n) = 2T(n/2) + Θ(1).",
      locator: {
        kind: "pdf-page",
        pageNumber: 3,
      },
    },
  ],
  warnings: [],
};

/**
 * Subsequent extraction snapshot of the same file as Fixture A, illustrating distinct UUID v4 snapshot identity.
 */
export const readablePdfReextractedFixture: SourceDocument = {
  id: FIXTURE_IDS.readablePdfReextracted.documentId,
  fileName: "DataStructures-Week03.pdf",
  format: "pdf",
  status: "ready",
  segments: [
    {
      id: FIXTURE_IDS.readablePdfReextracted.segment1Id,
      text: "Week 3: Binary Search Trees\nA binary search tree satisfies left.key < node.key < right.key for all distinct keys.",
      locator: {
        kind: "pdf-page",
        pageNumber: 1,
      },
    },
  ],
  warnings: [],
};

/**
 * Fixture B — Partially extracted PDF: readable segments with omitted page 3, partial status,
 * and warnings including a locator for page 3 which has no corresponding extracted segment.
 */
export const partialPdfFixture: SourceDocument = {
  id: FIXTURE_IDS.partialPdf.documentId,
  fileName: "Algorithms-PastPaper-Sample.pdf",
  format: "pdf",
  status: "partial",
  segments: [
    {
      id: FIXTURE_IDS.partialPdf.segment1Id,
      text: "Section A: Answer all questions. Total marks for Section A: 30.",
      locator: {
        kind: "pdf-page",
        pageNumber: 1,
      },
    },
    {
      id: FIXTURE_IDS.partialPdf.segment2Id,
      text: "Question 1 (10 marks): Compare Dijkstra's algorithm and Bellman-Ford on graphs with negative edges.",
      locator: {
        kind: "pdf-page",
        pageNumber: 2,
      },
    },
    {
      id: FIXTURE_IDS.partialPdf.segment3Id,
      text: "Question 3 (20 marks): Prove that merge sort runs in O(n log n) worst-case time.",
      locator: {
        kind: "pdf-page",
        pageNumber: 4,
      },
    },
  ],
  warnings: [
    {
      code: "UNREADABLE_CONTENT",
      message: "Page 3 contained no extractable text and was omitted from the extracted segments.",
      locator: {
        kind: "pdf-page",
        pageNumber: 3,
      },
    },
    {
      code: "OMITTED_VISUAL_CONTENT",
      message: "Graph diagram on page 2 was omitted during text-only extraction.",
      locator: {
        kind: "pdf-page",
        pageNumber: 2,
      },
    },
  ],
};

/**
 * Fixture C — Unusable scanned PDF: zero segments, unusable status, NO_USABLE_TEXT warning
 * plus an additional visual-content warning (models an extraction outcome, not OCR).
 */
export const unusableScannedPdfFixture: SourceDocument = {
  id: FIXTURE_IDS.unusableScannedPdf.documentId,
  fileName: "ScannedHandout-ImageOnly.pdf",
  format: "pdf",
  status: "unusable",
  segments: [],
  warnings: [
    {
      code: "NO_USABLE_TEXT",
      message:
        "No usable text could be extracted because the PDF appears to contain image-only scans.",
    },
    {
      code: "OMITTED_VISUAL_CONTENT",
      message: "Scanned image content on page 1 could not be converted to text without OCR.",
      locator: {
        kind: "pdf-page",
        pageNumber: 1,
      },
    },
  ],
};

/**
 * Fixture D — Readable DOCX: ordered segments mixing valid paragraph locators
 * and an omitted locator where reliable paragraph numbering was unavailable.
 */
export const readableDocxFixture: SourceDocument = {
  id: FIXTURE_IDS.readableDocx.documentId,
  fileName: "SoftwareEngineering-Syllabus.docx",
  format: "docx",
  status: "ready",
  segments: [
    {
      id: FIXTURE_IDS.readableDocx.segment1Id,
      text: "Course Learning Outcome 1: Analyze functional and non-functional requirements for modular software systems.",
      locator: {
        kind: "docx-paragraph",
        paragraphNumber: 1,
      },
    },
    {
      id: FIXTURE_IDS.readableDocx.segment2Id,
      text: "Course Learning Outcome 2: Apply automated unit and integration testing to verify runtime invariants.",
      locator: {
        kind: "docx-paragraph",
        paragraphNumber: 2,
      },
    },
    {
      id: FIXTURE_IDS.readableDocx.segment3Id,
      text: "Assessment Breakdown — Coursework: 40%, Final Examination: 60%.",
    },
  ],
  warnings: [],
};

/**
 * Fixture E — Readable PPTX: valid slide locators, ordered content,
 * and multiple segments originating from the same slide (slide 2).
 */
export const readablePptxFixture: SourceDocument = {
  id: FIXTURE_IDS.readablePptx.documentId,
  fileName: "OperatingSystems-Lecture04.pptx",
  format: "pptx",
  status: "ready",
  segments: [
    {
      id: FIXTURE_IDS.readablePptx.segment1Id,
      text: "Lecture 4: CPU Scheduling Fundamentals",
      locator: {
        kind: "pptx-slide",
        slideNumber: 1,
      },
    },
    {
      id: FIXTURE_IDS.readablePptx.segment2Id,
      text: "Preemptive vs. Non-Preemptive Scheduling",
      locator: {
        kind: "pptx-slide",
        slideNumber: 2,
      },
    },
    {
      id: FIXTURE_IDS.readablePptx.segment3Id,
      text: "Round-robin scheduling assigns a fixed time quantum q to each ready process in FIFO order.",
      locator: {
        kind: "pptx-slide",
        slideNumber: 2,
      },
    },
    {
      id: FIXTURE_IDS.readablePptx.segment4Id,
      text: "Average waiting time: W̄ = (1/n) ∑ᵢ₌₁ⁿ Wᵢ, where turnaround time Tᵢ = Wᵢ + Bᵢ.",
      locator: {
        kind: "pptx-slide",
        slideNumber: 3,
      },
    },
  ],
  warnings: [],
};

/**
 * Fixture F — Document with unavailable provenance: usable extracted content with omitted locators,
 * partial status, and an explicit PROVENANCE_UNAVAILABLE warning.
 */
export const unavailableProvenanceFixture: SourceDocument = {
  id: FIXTURE_IDS.unavailableProvenance.documentId,
  fileName: "DatabaseNormalization-Notes.docx",
  format: "docx",
  status: "partial",
  segments: [
    {
      id: FIXTURE_IDS.unavailableProvenance.segment1Id,
      text: "First Normal Form (1NF) requires every attribute domain to contain atomic, indivisible values.",
    },
    {
      id: FIXTURE_IDS.unavailableProvenance.segment2Id,
      text: "Boyce-Codd Normal Form (BCNF) requires every non-trivial functional dependency X → Y to have X as a superkey.",
    },
  ],
  warnings: [
    {
      code: "PROVENANCE_UNAVAILABLE",
      message:
        "Reliable paragraph locators could not be recovered from the DOCX document structure.",
    },
  ],
};

export const validSourceDocumentFixtures: readonly SourceDocument[] = [
  readablePdfFixture,
  readablePdfReextractedFixture,
  partialPdfFixture,
  unusableScannedPdfFixture,
  readableDocxFixture,
  readablePptxFixture,
  unavailableProvenanceFixture,
];
