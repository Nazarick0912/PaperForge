import {
  SourceDocumentSchema,
  projectSourceSegmentText,
  sourceReferenceResolves,
  type SourceDocument,
  type SourceReference,
  type SourceSegmentEvidence,
} from "@paperforge/shared";
import { describe, expect, it } from "vitest";
import { createServiceFixtures, SERVICE_FIXTURE_IDS } from "../src/services/fixtures/index.js";
import { resolveSourceContext, type SourceContextIssueCode } from "../src/services/index.js";

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

const SECONDARY_READY_DOC: SourceDocument = {
  id: "f0000004-000d-4d01-8d01-0000000000d1",
  fileName: "Synthetic-DataStructures-Supplementary.docx",
  format: "docx",
  status: "ready",
  segments: [
    {
      id: "f0000004-000d-4d11-9d11-0000000000d1",
      text: "Synthetic supplementary paragraph without locator metadata.",
    },
    {
      id: "f0000004-000d-4d12-ad12-0000000000d2",
      text: "UNSELECTED_SECRET_MARKER_PF027: This unselected segment must never leak into segment-only projection.",
      locator: {
        kind: "docx-paragraph",
        paragraphNumber: 2,
      },
    },
  ],
  warnings: [],
};

describe("resolveSourceContext", () => {
  describe("positive selection, ordering, deduplication, and projection", () => {
    it("resolves document-level selection for a ready source document", () => {
      const { sources } = createServiceFixtures();
      const result = resolveSourceContext(
        [{ documentId: sources.instructional.id }],
        [sources.instructional],
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.context.hasPartialSources).toBe(false);
      expect(result.context.requestedReferences).toEqual([
        { documentId: sources.instructional.id },
      ]);
      expect(result.context.sources).toHaveLength(1);
      expect(result.context.sources[0]).toEqual({
        document: {
          id: sources.instructional.id,
          fileName: sources.instructional.fileName,
          format: "pdf",
          status: "ready",
        },
        selectedSegments: sources.instructional.segments,
        selectionScope: "document",
        warnings: [],
      });
    });

    it("resolves segment-level selection in canonical document order and excludes unselected segments", () => {
      const { sources } = createServiceFixtures();
      const result = resolveSourceContext(
        [
          {
            documentId: sources.instructional.id,
            segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
          },
          {
            documentId: sources.instructional.id,
            segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
          },
        ],
        [sources.instructional],
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const entry = result.context.sources[0]!;
      expect(entry.selectionScope).toBe("segments");
      expect(entry.selectedSegments.map((segment) => segment.id)).toEqual([
        SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
      ]);
      // requestedReferences retains first-occurrence request order
      expect(result.context.requestedReferences).toEqual([
        {
          documentId: sources.instructional.id,
          segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg2Id,
        },
        {
          documentId: sources.instructional.id,
          segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        },
      ]);
    });

    it("preserves first-occurrence ordering across multiple documents and supports locator-less segments", () => {
      const { sources } = createServiceFixtures();
      const result = resolveSourceContext(
        [
          {
            documentId: SECONDARY_READY_DOC.id,
            segmentId: SECONDARY_READY_DOC.segments[0]!.id,
          },
          {
            documentId: sources.instructional.id,
          },
        ],
        [sources.instructional, SECONDARY_READY_DOC, sources.unusableScan],
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.context.sources.map((entry) => entry.document.id)).toEqual([
        SECONDARY_READY_DOC.id,
        sources.instructional.id,
      ]);
      expect(result.context.sources[0]?.selectedSegments).toEqual([
        {
          id: SECONDARY_READY_DOC.segments[0]!.id,
          text: SECONDARY_READY_DOC.segments[0]!.text,
        },
      ]);
      expect(result.context.hasPartialSources).toBe(false);
    });

    it("matches UUIDs case-insensitively, preserves canonical snapshot spelling, and deduplicates variants", () => {
      const { sources } = createServiceFixtures();
      const upperDocId = sources.instructional.id.toUpperCase();
      const upperSeg1Id = SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id.toUpperCase();

      const result = resolveSourceContext(
        [
          { documentId: upperDocId, segmentId: undefined },
          { documentId: sources.instructional.id },
          { documentId: upperDocId, segmentId: upperSeg1Id },
          {
            documentId: sources.instructional.id,
            segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
          },
        ],
        [sources.instructional],
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      // Distinct document-level and segment-level entries are retained once each with canonical spelling
      expect(result.context.requestedReferences).toEqual([
        { documentId: sources.instructional.id },
        {
          documentId: sources.instructional.id,
          segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
        },
      ]);
      // Document-level returned reference omits segmentId property cleanly
      expect(Object.hasOwn(result.context.requestedReferences[0]!, "segmentId")).toBe(false);
      // Mixed document + segment selection consolidates to document scope with all segments once
      expect(result.context.sources[0]?.selectionScope).toBe("document");
      expect(result.context.sources[0]?.selectedSegments).toHaveLength(2);
    });

    it("accepts partial documents, preserves all warnings on segment-only selection, and ignores unrequested partial/unusable docs", () => {
      const { sources } = createServiceFixtures();

      // Request only segment 1 of the partial document (warning is on page 3)
      const partialResult = resolveSourceContext(
        [
          {
            documentId: sources.partialPastPaper.id,
            segmentId: SERVICE_FIXTURE_IDS.sources.partialPastPaperSeg1Id,
          },
        ],
        [sources.instructional, sources.partialPastPaper, sources.unusableScan],
      );

      expect(partialResult.ok).toBe(true);
      if (!partialResult.ok) return;

      expect(partialResult.context.hasPartialSources).toBe(true);
      expect(partialResult.context.sources[0]?.document.status).toBe("partial");
      expect(partialResult.context.sources[0]?.selectionScope).toBe("segments");
      expect(partialResult.context.sources[0]?.selectedSegments).toHaveLength(1);
      expect(partialResult.context.sources[0]?.warnings).toEqual(sources.partialPastPaper.warnings);

      // Unrequested partial and unusable snapshots must not fail or flip hasPartialSources
      const readyOnlyResult = resolveSourceContext(
        [{ documentId: sources.instructional.id }],
        [sources.instructional, sources.partialPastPaper, sources.unusableScan],
      );

      expect(readyOnlyResult.ok).toBe(true);
      if (!readyOnlyResult.ok) return;

      expect(readyOnlyResult.context.hasPartialSources).toBe(false);
      expect(readyOnlyResult.context.sources).toHaveLength(1);
    });

    it("projects strictly metadata-only document objects and excludes unselected segment text", () => {
      const result = resolveSourceContext(
        [
          {
            documentId: SECONDARY_READY_DOC.id,
            segmentId: SECONDARY_READY_DOC.segments[0]!.id,
          },
        ],
        [SECONDARY_READY_DOC],
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const entry = result.context.sources[0]!;
      expect(Object.keys(entry.document).sort()).toEqual(["fileName", "format", "id", "status"]);
      expect("segments" in entry.document).toBe(false);
      expect("warnings" in entry.document).toBe(false);
      expect(entry.selectedSegments).toHaveLength(1);
      expect(JSON.stringify(result.context)).not.toContain("UNSELECTED_SECRET_MARKER_PF027");
    });
  });

  describe("rejection behavior across all seven issue codes", () => {
    it("rejects empty requestedReferences with EMPTY_REFERENCES", () => {
      const { sources } = createServiceFixtures();
      const result = resolveSourceContext([], [sources.instructional]);

      expect(result.ok).toBe(false);
      if (result.ok) return;

      expect("context" in result).toBe(false);
      expect(result.issues.map((issue) => issue.code)).toEqual(["EMPTY_REFERENCES"]);
      expect(result.issues[0]?.path).toBe("requestedReferences");
    });

    it("rejects malformed references with INVALID_REFERENCE", () => {
      const { sources } = createServiceFixtures();
      const result = resolveSourceContext([{ documentId: "not-a-uuid" }], [sources.instructional]);

      expect(result.ok).toBe(false);
      if (result.ok) return;

      expect(result.issues[0]?.code).toBe("INVALID_REFERENCE");
      expect(result.issues[0]?.path).toBe("requestedReferences[0].documentId");
    });

    it("rejects malformed supplied source snapshots with INVALID_DOCUMENT even when unrequested", () => {
      const { sources } = createServiceFixtures();
      const malformedDoc = {
        ...sources.partialPastPaper,
        status: "ready", // invalid: ready document with non-empty warnings
      } as unknown as SourceDocument;

      const result = resolveSourceContext(
        [{ documentId: sources.instructional.id }],
        [sources.instructional, malformedDoc],
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;

      expect(result.issues[0]?.code).toBe("INVALID_DOCUMENT");
      expect(result.issues[0]?.path).toBe("availableDocuments[1].warnings");
    });

    it("rejects exact and case-only duplicate supplied document IDs with DUPLICATE_DOCUMENT_ID", () => {
      const { sources } = createServiceFixtures();
      const upperDuplicate: SourceDocument = {
        ...sources.instructional,
        id: sources.instructional.id.toUpperCase(),
      };

      const result = resolveSourceContext(
        [{ documentId: sources.instructional.id }],
        [sources.instructional, upperDuplicate],
      );

      expect(result.ok).toBe(false);
      if (result.ok) return;

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.code).toBe("DUPLICATE_DOCUMENT_ID");
      expect(result.issues[0]?.path).toBe("availableDocuments[1].id");
    });

    it("rejects missing requested document with MISSING_SOURCE_DOCUMENT", () => {
      const { sources } = createServiceFixtures();
      const missingId = "f0999999-000f-4f99-8f99-0000000000ff";
      const result = resolveSourceContext([{ documentId: missingId }], [sources.instructional]);

      expect(result.ok).toBe(false);
      if (result.ok) return;

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.code).toBe("MISSING_SOURCE_DOCUMENT");
      expect(result.issues[0]?.path).toBe("requestedReferences[0].documentId");
    });

    it("rejects requested unusable source document with UNUSABLE_SOURCE_DOCUMENT despite document-level sourceReferenceResolves === true", () => {
      const { sources } = createServiceFixtures();
      const ref: SourceReference = { documentId: sources.unusableScan.id };

      // Accepted PF-02.2 identity resolver allows document-level traceability to unusable snapshots
      expect(sourceReferenceResolves(ref, sources.unusableScan)).toBe(true);

      // Generation-context resolver explicitly enforces usability eligibility
      const result = resolveSourceContext([ref], [sources.instructional, sources.unusableScan]);
      expect(result.ok).toBe(false);
      if (result.ok) return;

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.code).toBe("UNUSABLE_SOURCE_DOCUMENT");
      expect(result.issues[0]?.path).toBe("requestedReferences[0].documentId");

      // Deterministic priority: unusable document with a segmentId reports UNUSABLE_SOURCE_DOCUMENT only
      const segOnUnusable = resolveSourceContext(
        [
          {
            documentId: sources.unusableScan.id,
            segmentId: "f0888888-000e-4e88-8e88-0000000000ee",
          },
        ],
        [sources.unusableScan],
      );
      expect(segOnUnusable.ok).toBe(false);
      if (!segOnUnusable.ok) {
        expect(segOnUnusable.issues).toHaveLength(1);
        expect(segOnUnusable.issues[0]?.code).toBe("UNUSABLE_SOURCE_DOCUMENT");
      }
    });

    it("rejects missing segment, foreign-document segment, and nonexistent segment paired with document-level scope", () => {
      const { sources } = createServiceFixtures();
      const nonexistentSegId = "f0888888-000e-4e88-8e88-0000000000ee";

      // Foreign segment ID from partialPastPaper requested against instructional document
      const foreignResult = resolveSourceContext(
        [
          {
            documentId: sources.instructional.id,
            segmentId: SERVICE_FIXTURE_IDS.sources.partialPastPaperSeg1Id,
          },
        ],
        [sources.instructional, sources.partialPastPaper],
      );
      expect(foreignResult.ok).toBe(false);
      if (!foreignResult.ok) {
        expect(foreignResult.issues[0]?.code).toBe("MISSING_SOURCE_SEGMENT");
        expect(foreignResult.issues[0]?.path).toBe("requestedReferences[0].segmentId");
      }

      // Amendment 2: valid document-level ref + nonexistent segment ref MUST fail
      const mixedInvalidResult = resolveSourceContext(
        [
          { documentId: sources.instructional.id },
          {
            documentId: sources.instructional.id,
            segmentId: SERVICE_FIXTURE_IDS.sources.instructionalSeg1Id,
          },
          {
            documentId: sources.instructional.id,
            segmentId: nonexistentSegId,
          },
        ],
        [sources.instructional],
      );
      expect(mixedInvalidResult.ok).toBe(false);
      if (!mixedInvalidResult.ok) {
        expect(mixedInvalidResult.issues).toHaveLength(1);
        expect(mixedInvalidResult.issues[0]?.code).toBe("MISSING_SOURCE_SEGMENT");
        expect(mixedInvalidResult.issues[0]?.path).toBe("requestedReferences[2].segmentId");
      }
    });

    it("exercises deterministic issue priority and covers all seven documented issue codes", () => {
      const { sources } = createServiceFixtures();
      const observedCodes = new Set<SourceContextIssueCode>();

      const cases: Array<() => ReturnType<typeof resolveSourceContext>> = [
        () => resolveSourceContext([], [sources.instructional]),
        () => resolveSourceContext([{ documentId: "bad" }], [sources.instructional]),
        () =>
          resolveSourceContext(
            [{ documentId: sources.instructional.id }],
            [{} as unknown as SourceDocument],
          ),
        () =>
          resolveSourceContext(
            [{ documentId: sources.instructional.id }],
            [sources.instructional, sources.instructional],
          ),
        () =>
          resolveSourceContext(
            [{ documentId: "f0999999-000f-4f99-8f99-0000000000ff" }],
            [sources.instructional],
          ),
        () =>
          resolveSourceContext([{ documentId: sources.unusableScan.id }], [sources.unusableScan]),
        () =>
          resolveSourceContext(
            [
              {
                documentId: sources.instructional.id,
                segmentId: "f0888888-000e-4e88-8e88-0000000000ee",
              },
            ],
            [sources.instructional],
          ),
      ];

      for (const run of cases) {
        const res = run();
        expect(res.ok).toBe(false);
        if (!res.ok) {
          for (const issue of res.issues) {
            observedCodes.add(issue.code);
          }
        }
      }

      expect([...observedCodes].sort()).toEqual([
        "DUPLICATE_DOCUMENT_ID",
        "EMPTY_REFERENCES",
        "INVALID_DOCUMENT",
        "INVALID_REFERENCE",
        "MISSING_SOURCE_DOCUMENT",
        "MISSING_SOURCE_SEGMENT",
        "UNUSABLE_SOURCE_DOCUMENT",
      ]);
    });
  });

  describe("immutability, isolation, determinism, and malformed ordinary inputs", () => {
    it("accepts deeply frozen inputs and isolates returned output from caller-owned snapshots", () => {
      const { sources } = createServiceFixtures();
      const originalSnapshot = createServiceFixtures().sources.partialPastPaper;
      const frozenRefs = deepFreeze([
        {
          documentId: sources.partialPastPaper.id,
          segmentId: SERVICE_FIXTURE_IDS.sources.partialPastPaperSeg1Id,
        },
      ]);
      const frozenDocs = deepFreeze([sources.partialPastPaper]);

      const first = resolveSourceContext(frozenRefs, frozenDocs);
      const second = resolveSourceContext(frozenRefs, frozenDocs);

      expect(first).toEqual(second);
      expect(first.ok).toBe(true);
      if (!first.ok) return;

      // Mutate returned objects and verify caller inputs remain untouched
      const mutableEntry = first.context.sources[0] as unknown as {
        document: { fileName: string };
        selectedSegments: Array<{ text: string; locator?: { pageNumber: number } }>;
        warnings: Array<{ message: string; locator?: { pageNumber: number } }>;
      };
      const mutableRefs = first.context.requestedReferences as unknown as Array<{
        documentId: string;
      }>;
      mutableRefs[0]!.documentId = "mutated-ref-id";
      mutableEntry.document.fileName = "mutated.pdf";
      mutableEntry.selectedSegments[0]!.text = "mutated text";
      mutableEntry.selectedSegments[0]!.locator!.pageNumber = 999;
      mutableEntry.warnings[0]!.message = "mutated warning";
      mutableEntry.warnings[0]!.locator!.pageNumber = 888;

      expect(frozenRefs[0]?.documentId).toBe(originalSnapshot.id);
      expect(sources.partialPastPaper).toEqual(originalSnapshot);
    });

    it("handles ordinary malformed JSON-compatible values and strict unknown keys without throwing", () => {
      const { sources } = createServiceFixtures();
      const nonArrayBoth = resolveSourceContext(
        null as unknown as readonly SourceReference[],
        "not-an-array" as unknown as readonly SourceDocument[],
      );
      expect(nonArrayBoth.ok).toBe(false);
      if (!nonArrayBoth.ok) {
        expect(nonArrayBoth.issues.map((issue) => issue.code)).toEqual([
          "INVALID_REFERENCE",
          "INVALID_DOCUMENT",
        ]);
      }

      const sparseRefs = new Array<SourceReference>(1);
      const sparseResult = resolveSourceContext(sparseRefs, [null as unknown as SourceDocument]);
      expect(sparseResult.ok).toBe(false);
      if (!sparseResult.ok) {
        expect(sparseResult.issues.map((issue) => issue.code)).toEqual([
          "INVALID_REFERENCE",
          "INVALID_DOCUMENT",
        ]);
      }

      const unknownFieldRef = {
        documentId: sources.instructional.id,
        extraKey: true,
      } as unknown as SourceReference;
      const unknownKeyResult = resolveSourceContext([unknownFieldRef], [sources.instructional]);
      expect(unknownKeyResult.ok).toBe(false);
      if (!unknownKeyResult.ok) {
        expect(unknownKeyResult.issues[0]?.code).toBe("INVALID_REFERENCE");
      }
    });

    it("preserves exact own-property presence of locator (omitted, explicit undefined, assigned) on segments and warnings (OBS-P02-020)", () => {
      const makeMixedLocatorDoc = (): SourceDocument => ({
        id: "f0000009-000a-4a01-8a01-0000000000a9",
        fileName: "Synthetic-Mixed-Locators.pdf",
        format: "pdf",
        status: "partial",
        segments: [
          {
            id: "f0000009-000a-4a11-9a11-0000000000a1",
            text: "Segment 1: omitted locator property.",
          },
          {
            id: "f0000009-000a-4a12-aa12-0000000000a2",
            text: "Segment 2: explicit own undefined locator property.",
            locator: undefined,
          },
          {
            id: "f0000009-000a-4a13-ba13-0000000000a3",
            text: "Segment 3: assigned valid pdf-page locator.",
            locator: { kind: "pdf-page", pageNumber: 2 },
          },
        ],
        warnings: [
          {
            code: "PROVENANCE_UNAVAILABLE",
            message: "Warning 1: omitted locator property.",
          },
          {
            code: "LAYOUT_UNCERTAIN",
            message: "Warning 2: explicit own undefined locator property.",
            locator: undefined,
          },
          {
            code: "OMITTED_VISUAL_CONTENT",
            message: "Warning 3: assigned valid pdf-page locator.",
            locator: { kind: "pdf-page", pageNumber: 3 },
          },
        ],
      });

      const mutableInputDoc = makeMixedLocatorDoc();
      const parsedBefore = SourceDocumentSchema.safeParse(mutableInputDoc);
      expect(parsedBefore.success).toBe(true);
      if (!parsedBefore.success) return;

      // Confirm accepted SourceDocumentSchema retains exact pre-resolution own-property presence
      expect(Object.hasOwn(parsedBefore.data.segments[0]!, "locator")).toBe(false);
      expect(Object.hasOwn(parsedBefore.data.segments[1]!, "locator")).toBe(true);
      expect(parsedBefore.data.segments[1]!.locator).toBeUndefined();
      expect(Object.hasOwn(parsedBefore.data.segments[2]!, "locator")).toBe(true);
      expect(parsedBefore.data.segments[2]!.locator).toStrictEqual({
        kind: "pdf-page",
        pageNumber: 2,
      });

      expect(Object.hasOwn(parsedBefore.data.warnings[0]!, "locator")).toBe(false);
      expect(Object.hasOwn(parsedBefore.data.warnings[1]!, "locator")).toBe(true);
      expect(parsedBefore.data.warnings[1]!.locator).toBeUndefined();
      expect(Object.hasOwn(parsedBefore.data.warnings[2]!, "locator")).toBe(true);
      expect(parsedBefore.data.warnings[2]!.locator).toStrictEqual({
        kind: "pdf-page",
        pageNumber: 3,
      });

      // Resolve against deeply frozen input (also verifying derived doc-level ref normalization remains intact)
      const frozenDoc = deepFreeze(makeMixedLocatorDoc());
      const frozenRefs = deepFreeze([{ documentId: frozenDoc.id, segmentId: undefined }]);
      const frozenResult = resolveSourceContext(frozenRefs, [frozenDoc]);

      expect(frozenResult.ok).toBe(true);
      if (!frozenResult.ok) return;

      // Derived document-level requestedReference still intentionally omits segmentId
      expect(Object.hasOwn(frozenResult.context.requestedReferences[0]!, "segmentId")).toBe(false);

      const entry = frozenResult.context.sources[0]!;
      expect(entry.selectedSegments).toHaveLength(3);
      expect(entry.warnings).toHaveLength(3);

      // Segments own-property presence, values, and strict structural equality
      expect(Object.hasOwn(entry.selectedSegments[0]!, "locator")).toBe(false);
      expect(entry.selectedSegments[0]!.locator).toBeUndefined();
      expect(Object.hasOwn(entry.selectedSegments[1]!, "locator")).toBe(true);
      expect(entry.selectedSegments[1]!.locator).toBeUndefined();
      expect(Object.hasOwn(entry.selectedSegments[2]!, "locator")).toBe(true);
      expect(entry.selectedSegments[2]!.locator).toStrictEqual({
        kind: "pdf-page",
        pageNumber: 2,
      });
      expect(entry.selectedSegments).toStrictEqual(frozenDoc.segments);
      expect(entry.selectedSegments[2]!.locator).not.toBe(frozenDoc.segments[2]!.locator);

      // Warnings own-property presence, values, order, and strict structural equality
      expect(Object.hasOwn(entry.warnings[0]!, "locator")).toBe(false);
      expect(entry.warnings[0]!.locator).toBeUndefined();
      expect(Object.hasOwn(entry.warnings[1]!, "locator")).toBe(true);
      expect(entry.warnings[1]!.locator).toBeUndefined();
      expect(Object.hasOwn(entry.warnings[2]!, "locator")).toBe(true);
      expect(entry.warnings[2]!.locator).toStrictEqual({
        kind: "pdf-page",
        pageNumber: 3,
      });
      expect(entry.warnings).toStrictEqual(frozenDoc.warnings);
      expect(entry.warnings[2]!.locator).not.toBe(frozenDoc.warnings[2]!.locator);

      // Mutating returned assigned locators does not affect caller-owned mutable snapshot
      const mutableResult = resolveSourceContext(
        [{ documentId: mutableInputDoc.id }],
        [mutableInputDoc],
      );
      expect(mutableResult.ok).toBe(true);
      if (!mutableResult.ok) return;

      const returnedSegLoc = mutableResult.context.sources[0]!.selectedSegments[2]!.locator as {
        kind: "pdf-page";
        pageNumber: number;
      };
      const returnedWarnLoc = mutableResult.context.sources[0]!.warnings[2]!.locator as {
        kind: "pdf-page";
        pageNumber: number;
      };
      returnedSegLoc.pageNumber = 777;
      returnedWarnLoc.pageNumber = 888;

      expect(mutableInputDoc.segments[2]!.locator).toStrictEqual({
        kind: "pdf-page",
        pageNumber: 2,
      });
      expect(mutableInputDoc.warnings[2]!.locator).toStrictEqual({
        kind: "pdf-page",
        pageNumber: 3,
      });
    });
  });

  describe("enriched hybrid-ingestion SourceContext projection (PF-04.2 / PF42-D04)", () => {
    const SHA_BASE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const SHA_MID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const SHA_LEAF = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    const SHA_SIBLING = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const SHA_UNRELATED = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

    function createDocxParagraphDocument(): SourceDocument {
      const segment = {
        id: SECONDARY_READY_DOC.segments[1]!.id,
        text: "  Native paragraph text.\n",
        locator: { kind: "docx-paragraph", paragraphNumber: 2 } as const,
      };
      return {
        ...SECONDARY_READY_DOC,
        segments: [segment],
        ingestion: {
          version: 1,
          segmentEvidence: [
            {
              segmentId: segment.id,
              kind: "text",
              origin: "native",
              provenance: {
                kind: "docx",
                section: "body",
                granularity: "structural-element",
                elementId: "w:p[2]",
              },
            },
          ],
          visualAssets: [],
          auxiliaryContent: [],
          unresolvedVisuals: [],
        },
      };
    }

    it.each([
      { count: 1, rootParagraph: 5, valid: false },
      { count: 3, rootParagraph: 5, valid: false },
      { count: 5001, rootParagraph: 2, valid: true },
      { count: 3, rootParagraph: undefined, valid: true },
    ])(
      "checks canonical DOCX paragraph 2 against $count assets rooted at paragraph $rootParagraph",
      ({ count, rootParagraph, valid }) => {
        const doc = createDocxParagraphDocument();
        const ingestion = doc.ingestion!;
        const assetId = (n: number) => "82000000-0000-4000-a000-" + String(n).padStart(12, "0");
        const image = {
          mimeType: "image/png",
          byteLength: 1024,
          sha256: SHA_BASE,
          provenance: {
            kind: "docx",
            section: "body",
            granularity: "structural-element",
            elementId: "w:drawing[1]",
          } as const,
        };
        // Leaf first so validation must discover the original through the chain.
        for (let n = count; n > 1; n--) {
          ingestion.visualAssets.push({
            ...image,
            id: assetId(n),
            kind: "derived-image",
            derivedFrom: { assetId: assetId(n - 1), transformation: "crop" },
          });
        }
        ingestion.visualAssets.push({
          ...image,
          id: assetId(1),
          kind: "embedded-original",
          provenance: {
            ...image.provenance,
            ...(rootParagraph === undefined ? {} : { paragraphNumber: rootParagraph }),
          },
        });
        ingestion.segmentEvidence[0]!.visualAssetIds = [assetId(count)];
        const result = resolveSourceContext([{ documentId: doc.id }], [deepFreeze(doc)]);
        expect(result.ok).toBe(valid);
        if (result.ok) {
          const structured = result.context.sources[0]!.structuredContext!;
          expect(structured.visualAssets).toHaveLength(count);
          expect(structured.segmentEvidence[0]!.provenance).toStrictEqual(
            ingestion.segmentEvidence[0]!.provenance,
          );
          expect(structured.visualAssets.at(-1)!.provenance).toStrictEqual(
            ingestion.visualAssets.at(-1)!.provenance,
          );
        } else {
          expect(result.issues).toMatchObject([
            {
              code: "INVALID_DOCUMENT",
              path: "availableDocuments[0].ingestion.segmentEvidence[0].visualAssetIds[0]",
            },
          ]);
        }
      },
    );

    it.each([5, 2, undefined])(
      "checks a DOCX extraction-loss warning at paragraph %s against canonical paragraph 2",
      (paragraphNumber) => {
        const doc = createDocxParagraphDocument();
        doc.status = "partial";
        doc.warnings = [
          {
            code: "UNREADABLE_CONTENT",
            message: "Some text was unreadable.",
            ...(paragraphNumber === undefined
              ? {}
              : { locator: { kind: "docx-paragraph", paragraphNumber } as const }),
          },
        ];
        doc.ingestion!.segmentEvidence[0]!.extractionLosses = [
          { reason: "unreadable-content", explanation: "A word was unreadable.", warningIndex: 0 },
        ];
        const result = resolveSourceContext([{ documentId: doc.id }], [deepFreeze(doc)]);
        expect(result.ok).toBe(paragraphNumber !== 5);
        if (result.ok) {
          expect(result.context.hasPartialSources).toBe(true);
          const entry = result.context.sources[0]!;
          expect(entry.warnings).toStrictEqual(doc.warnings);
          expect(entry.selectedSegments).toStrictEqual(doc.segments);
          expect(entry.structuredContext!.segmentEvidence[0]!.provenance).not.toHaveProperty(
            "paragraphNumber",
          );
        } else {
          expect(result.issues).toMatchObject([
            {
              code: "INVALID_DOCUMENT",
              path: "availableDocuments[0].ingestion.segmentEvidence[0].extractionLosses[0].warningIndex",
            },
          ]);
        }
      },
    );

    it("rejects detailed DOCX paragraph 2 against canonical paragraph 5", () => {
      const doc = createDocxParagraphDocument();
      doc.segments[0]!.locator = { kind: "docx-paragraph", paragraphNumber: 5 };
      const provenance = doc.ingestion!.segmentEvidence[0]!.provenance;
      if (provenance.kind === "docx") provenance.paragraphNumber = 2;
      expect(SourceDocumentSchema.safeParse(doc).success).toBe(false);
    });

    function createEnrichedSourceDocument(): SourceDocument {
      const seg1Id = "e1000001-000a-4a11-8a11-0000000000a1";
      const seg2Id = "e1000001-000a-4a12-9a12-0000000000a2";
      const seg3Id = "e1000001-000a-4a13-aa13-0000000000a3";
      const assetOriginalPageId = "e1000001-000a-4a21-8a21-0000000000a1";
      const assetCropRegionId = "e1000001-000a-4a22-9a22-0000000000a2";
      const assetRotatedLeafId = "e1000001-000a-4a23-aa23-0000000000a3";
      const assetSiblingDerivedId = "e1000001-000a-4a24-ba24-0000000000a4";
      const assetUnrelatedPageId = "e1000001-000a-4a25-8a25-0000000000a5";

      const ev1: SourceSegmentEvidence = {
        segmentId: seg1Id,
        kind: "text",
        origin: "native",
        provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
      };

      const ev2: SourceSegmentEvidence = {
        segmentId: seg2Id,
        kind: "chart",
        origin: "ai",
        aiProvenance: {
          provider: "gemini",
          model: "gemini-2.5-flash",
          promptVersion: "v2",
          responseSchemaVersion: "v1",
        },
        provenance: {
          kind: "pdf",
          pageNumber: 2,
          granularity: "region",
          regionId: "chart-2",
          bounds: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 },
        },
        visualAssetIds: [assetRotatedLeafId],
        chart: {
          chartType: "bar",
          title: "Quarterly Synthetic Chart",
          yAxis: { scaleAvailable: false },
          categories: ["Q1", "Q2", "Q3", "Q4"],
          observedValues: [
            {
              precision: "approximate",
              category: "Q2",
              estimate: "tallest bar",
              basis: "relative bar height without y-axis scale",
            },
          ],
          trends: ["Q2 > Q4 > Q1 > Q3"],
        },
        uncertainty: {
          level: "medium",
          notes: ["Y-axis scale absent; heights are relative visual estimates."],
        },
        limitations: ["Exact scores cannot be derived from the source graphic."],
        interpretation: {
          summary: "INTERPRETATION_SECRET_PF42: Likely seasonal revenue peak in Q2.",
          notes: ["INTERPRETATION_NOTE_PF42: Non-factual speculative explanation."],
        },
      };

      const ev3: SourceSegmentEvidence = {
        segmentId: seg3Id,
        kind: "figure",
        origin: "ai",
        aiProvenance: {
          provider: "gemini",
          model: "gemini-2.5-flash",
          promptVersion: "v2",
        },
        provenance: {
          kind: "pdf",
          pageNumber: 3,
          granularity: "page",
        },
        visualAssetIds: [assetUnrelatedPageId],
        figure: {
          caption: "UNSELECTED_FIGURE_PF42",
          visibleLabels: ["Node X"],
          components: [{ id: "x", label: "Node X" }],
          relationships: [],
        },
      };

      return {
        id: "e1000001-000a-4a01-8a01-0000000000a1",
        fileName: "Synthetic-Enriched-Context.pdf",
        format: "pdf",
        status: "partial",
        segments: [
          {
            id: seg1Id,
            text: "Native page 1 introduction paragraph.",
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
          {
            id: seg2Id,
            text: projectSourceSegmentText(ev2),
            locator: { kind: "pdf-page", pageNumber: 2 },
          },
          {
            id: seg3Id,
            text: projectSourceSegmentText(ev3),
            locator: { kind: "pdf-page", pageNumber: 3 },
          },
        ],
        warnings: [
          {
            code: "OMITTED_VISUAL_CONTENT",
            message: "Page 4 complex diagram omitted.",
            locator: { kind: "pdf-page", pageNumber: 4 },
          },
        ],
        ingestion: {
          version: 1,
          segmentEvidence: [ev1, ev2, ev3],
          visualAssets: [
            {
              id: assetOriginalPageId,
              kind: "rendered-page",
              mimeType: "image/png",
              sha256: SHA_BASE,
              byteLength: 100_000,
              widthPx: 1200,
              heightPx: 1600,
              provenance: { kind: "pdf", pageNumber: 2, granularity: "page" },
            },
            {
              id: assetCropRegionId,
              kind: "rendered-region",
              mimeType: "image/png",
              sha256: SHA_MID,
              byteLength: 40_000,
              widthPx: 800,
              heightPx: 600,
              provenance: {
                kind: "pdf",
                pageNumber: 2,
                granularity: "region",
                regionId: "chart-2",
                bounds: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 },
              },
              derivedFrom: { assetId: assetOriginalPageId, transformation: "crop-region" },
            },
            {
              id: assetRotatedLeafId,
              kind: "derived-image",
              mimeType: "image/png",
              sha256: SHA_LEAF,
              byteLength: 41_000,
              widthPx: 600,
              heightPx: 800,
              provenance: {
                kind: "pdf",
                pageNumber: 2,
                granularity: "region",
                regionId: "chart-2",
                bounds: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 },
              },
              derivedFrom: { assetId: assetCropRegionId, transformation: "rotate-90-cw" },
            },
            {
              id: assetSiblingDerivedId,
              kind: "derived-image",
              mimeType: "image/webp",
              sha256: SHA_SIBLING,
              byteLength: 22_000,
              widthPx: 800,
              heightPx: 600,
              provenance: {
                kind: "pdf",
                pageNumber: 2,
                granularity: "region",
                regionId: "chart-2",
                bounds: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 },
              },
              derivedFrom: { assetId: assetCropRegionId, transformation: "convert-webp-sibling" },
            },
            {
              id: assetUnrelatedPageId,
              kind: "rendered-page",
              mimeType: "image/png",
              sha256: SHA_UNRELATED,
              byteLength: 95_000,
              widthPx: 1200,
              heightPx: 1600,
              provenance: { kind: "pdf", pageNumber: 3, granularity: "page" },
            },
          ],
          auxiliaryContent: [
            {
              id: "e1000001-000a-4a31-8a31-0000000000a1",
              kind: "header",
              text: "AUXILIARY_SECRET_PF42: Running header text.",
              origin: "native",
              provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
            },
          ],
          unresolvedVisuals: [
            {
              id: "e1000001-000a-4a41-8a41-0000000000a1",
              reasonCode: "VISUAL_PROCESSING_DISABLED",
              explanation: "UNRESOLVED_INTERNAL_NOTE_PF42: Page 4 skipped.",
              provenance: { kind: "pdf", pageNumber: 4, granularity: "page" },
              warningIndex: 0,
            },
          ],
        },
      };
    }

    it("omits structuredContext on legacy documents so legacy outputs stay structurally unchanged", () => {
      const { sources } = createServiceFixtures();
      const result = resolveSourceContext(
        [{ documentId: sources.instructional.id }],
        [sources.instructional],
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const entry = result.context.sources[0]!;
      expect(Object.hasOwn(entry, "structuredContext")).toBe(false);
    });

    it("projects selected segment evidence, ancestor asset lineage, and strips interpretations, siblings, unrelated assets, and auxiliary content", () => {
      const enriched = createEnrichedSourceDocument();
      const seg2Id = enriched.segments[1]!.id;

      const result = resolveSourceContext(
        [{ documentId: enriched.id.toUpperCase(), segmentId: seg2Id.toUpperCase() }],
        [enriched],
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.context.hasPartialSources).toBe(true);
      const entry = result.context.sources[0]!;
      expect(entry.selectionScope).toBe("segments");
      expect(entry.selectedSegments).toHaveLength(1);
      expect(entry.selectedSegments[0]!.id).toBe(seg2Id);
      // Existing document-level warnings remain preserved on segment-only selection
      expect(entry.warnings).toStrictEqual(enriched.warnings);

      expect(entry.structuredContext).toBeDefined();
      const structured = entry.structuredContext!;
      expect(structured.version).toBe(1);
      expect(structured.segmentEvidence).toHaveLength(1);
      const selectedEv = structured.segmentEvidence[0]!;
      expect(selectedEv.segmentId).toBe(seg2Id);
      expect(selectedEv.kind).toBe("chart");
      expect(selectedEv.uncertainty).toStrictEqual(
        enriched.ingestion!.segmentEvidence[1]!.uncertainty,
      );
      expect(selectedEv.limitations).toStrictEqual(
        enriched.ingestion!.segmentEvidence[1]!.limitations,
      );
      // Optional interpretation must be physically stripped from structured evidence
      expect(Object.hasOwn(selectedEv, "interpretation")).toBe(false);

      // Required asset + multi-hop ancestors retained in canonical snapshot order;
      // sibling derived asset and unrelated page 3 asset strictly excluded.
      expect(structured.visualAssets.map((asset) => asset.id)).toStrictEqual([
        "e1000001-000a-4a21-8a21-0000000000a1",
        "e1000001-000a-4a22-9a22-0000000000a2",
        "e1000001-000a-4a23-aa23-0000000000a3",
      ]);

      const serialized = JSON.stringify(result.context);
      expect(serialized).not.toContain("INTERPRETATION_SECRET_PF42");
      expect(serialized).not.toContain("INTERPRETATION_NOTE_PF42");
      expect(serialized).not.toContain("AUXILIARY_SECRET_PF42");
      expect(serialized).not.toContain("UNSELECTED_FIGURE_PF42");
      expect(serialized).not.toContain("convert-webp-sibling");
      expect(serialized).not.toContain("UNRESOLVED_INTERNAL_NOTE_PF42");
    });

    it("excludes all assets when only a native text segment without visual references is selected, and includes all selected evidence on document scope", () => {
      const enriched = createEnrichedSourceDocument();
      const seg1Id = enriched.segments[0]!.id;

      const seg1Only = resolveSourceContext(
        [{ documentId: enriched.id, segmentId: seg1Id }],
        [enriched],
      );
      expect(seg1Only.ok).toBe(true);
      if (seg1Only.ok) {
        expect(seg1Only.context.sources[0]?.structuredContext?.segmentEvidence).toHaveLength(1);
        expect(seg1Only.context.sources[0]?.structuredContext?.visualAssets).toStrictEqual([]);
      }

      const fullDoc = resolveSourceContext([{ documentId: enriched.id }], [enriched]);
      expect(fullDoc.ok).toBe(true);
      if (fullDoc.ok) {
        const structured = fullDoc.context.sources[0]?.structuredContext;
        expect(structured?.segmentEvidence).toHaveLength(3);
        expect(
          structured?.segmentEvidence.every((ev) => !Object.hasOwn(ev, "interpretation")),
        ).toBe(true);
        // Sibling derived asset is STILL excluded even at document scope because no segment references it
        expect(structured?.visualAssets.map((asset) => asset.id)).toStrictEqual([
          "e1000001-000a-4a21-8a21-0000000000a1",
          "e1000001-000a-4a22-9a22-0000000000a2",
          "e1000001-000a-4a23-aa23-0000000000a3",
          "e1000001-000a-4a25-8a25-0000000000a5",
        ]);
        expect(JSON.stringify(fullDoc.context)).not.toContain("AUXILIARY_SECRET_PF42");
        expect(JSON.stringify(fullDoc.context)).not.toContain("INTERPRETATION_SECRET_PF42");
      }
    });

    it("supports deeply frozen enriched inputs, isolates nested mutations, and produces deterministic repeated output", () => {
      const original = createEnrichedSourceDocument();
      const baseline = createEnrichedSourceDocument();
      const frozenRefs = deepFreeze([
        { documentId: original.id, segmentId: original.segments[1]!.id },
      ]);
      const frozenDocs = deepFreeze([original]);

      const first = resolveSourceContext(frozenRefs, frozenDocs);
      const second = resolveSourceContext(frozenRefs, frozenDocs);
      expect(first).toStrictEqual(second);
      expect(first.ok).toBe(true);
      if (!first.ok) return;

      // Mutate deeply nested projected evidence and asset objects
      const mutableStructured = first.context.sources[0]!.structuredContext as unknown as {
        segmentEvidence: Array<{
          uncertainty: { notes: string[] };
          chart: { categories: string[]; observedValues: Array<{ estimate: string }> };
          provenance: { bounds: { x0: number } };
        }>;
        visualAssets: Array<{ mimeType: string; provenance: { pageNumber: number } }>;
      };
      mutableStructured.segmentEvidence[0]!.uncertainty.notes[0] = "MUTATED_NOTE";
      mutableStructured.segmentEvidence[0]!.chart.categories[0] = "MUTATED_Q";
      mutableStructured.segmentEvidence[0]!.chart.observedValues[0]!.estimate = "MUTATED_EST";
      mutableStructured.segmentEvidence[0]!.provenance.bounds.x0 = 0.42;
      mutableStructured.visualAssets[0]!.mimeType = "image/mutated";
      mutableStructured.visualAssets[0]!.provenance.pageNumber = 99;

      expect(original).toStrictEqual(baseline);
    });

    it("rejects an auxiliary-only unusable enriched document as UNUSABLE_SOURCE_DOCUMENT", () => {
      const auxOnlyDoc: SourceDocument = {
        id: "e1000002-000b-4b01-8b01-0000000000b1",
        fileName: "Synthetic-AuxOnly.pdf",
        format: "pdf",
        status: "unusable",
        segments: [],
        warnings: [
          {
            code: "NO_USABLE_TEXT",
            message: "Only running headers were found.",
          },
        ],
        ingestion: {
          version: 1,
          segmentEvidence: [],
          visualAssets: [],
          auxiliaryContent: [
            {
              id: "e1000002-000b-4b31-8b31-0000000000b1",
              kind: "header",
              text: "Header text only",
              origin: "native",
              provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
            },
          ],
          unresolvedVisuals: [],
        },
      };

      const result = resolveSourceContext([{ documentId: auxOnlyDoc.id }], [auxOnlyDoc]);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.issues[0]?.code).toBe("UNUSABLE_SOURCE_DOCUMENT");
      }
    });

    it("retains canonical warnings, hasPartialSources, verbatim native text, and isolated extractionLosses for native extraction loss (OBS-P04-001)", () => {
      const verbatimText = "  P(A) = 1 / (n -   [denominator digit lost in native stream]  ";
      const docId = "e2000001-000a-4a01-8a01-0000000000a1";
      const segId = "e2000001-000a-4a11-9a11-0000000000a1";

      const nativeLossDoc: SourceDocument = {
        id: docId,
        fileName: "Synthetic-NativeLoss-Context.pdf",
        format: "pdf",
        status: "partial",
        segments: [
          {
            id: segId,
            text: verbatimText,
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
        ],
        warnings: [
          {
            code: "UNREADABLE_CONTENT",
            message: "Final digit of denominator was lost during native PDF text extraction.",
            locator: { kind: "pdf-page", pageNumber: 1 },
          },
        ],
        ingestion: {
          version: 1,
          segmentEvidence: [
            {
              segmentId: segId,
              kind: "text",
              origin: "native",
              provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
              extractionLosses: [
                {
                  reason: "unreadable-content",
                  explanation: "Final digit of denominator was lost.",
                  warningIndex: 0,
                },
              ],
            },
          ],
          visualAssets: [],
          auxiliaryContent: [],
          unresolvedVisuals: [],
        },
      };

      const frozenDoc = deepFreeze(structuredClone(nativeLossDoc));
      const result = resolveSourceContext([{ documentId: docId }], [frozenDoc]);
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.context.hasPartialSources).toBe(true);
      const entry = result.context.sources[0]!;
      expect(entry.document.status).toBe("partial");
      expect(entry.selectedSegments[0]!.text).toBe(verbatimText);
      expect(entry.warnings).toStrictEqual(nativeLossDoc.warnings);
      expect(entry.structuredContext?.segmentEvidence[0]!.extractionLosses).toStrictEqual([
        {
          reason: "unreadable-content",
          explanation: "Final digit of denominator was lost.",
          warningIndex: 0,
        },
      ]);

      // Verify nested mutation isolation on extractionLosses
      const mutableLoss = entry.structuredContext!.segmentEvidence[0]!.extractionLosses![0] as {
        explanation: string;
      };
      mutableLoss.explanation = "MUTATED_EXPLANATION";
      expect(frozenDoc.ingestion!.segmentEvidence[0]!.extractionLosses![0]!.explanation).toBe(
        "Final digit of denominator was lost.",
      );
    });

    it("preserves trusted structured origin when native and AI segments have identical marker-like compatibility text (OBS-P04-005)", () => {
      const docId = "e2000002-000a-4a01-8a01-0000000000a1";
      const nativeSegId = "e2000002-000a-4a11-9a11-0000000000a1";
      const aiSegId = "e2000002-000a-4a12-aa12-0000000000a2";
      const assetId = "e2000002-000a-4a21-8a21-0000000000a1";

      const aiEv: SourceSegmentEvidence = {
        segmentId: aiSegId,
        kind: "text",
        origin: "ai",
        aiProvenance: { provider: "gemini", model: "gemini-2.5-flash", promptVersion: "v2" },
        provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
        visualAssetIds: [assetId],
        recoveredText: "Question 1\n[TEXT]\n[UNCERTAINTY: high]\nShared marker-like text.",
      };
      const identicalText = projectSourceSegmentText(aiEv);

      const doc: SourceDocument = {
        id: docId,
        fileName: "Synthetic-IdenticalMarkerText.pdf",
        format: "pdf",
        status: "ready",
        segments: [
          { id: nativeSegId, text: identicalText, locator: { kind: "pdf-page", pageNumber: 1 } },
          { id: aiSegId, text: identicalText, locator: { kind: "pdf-page", pageNumber: 1 } },
        ],
        warnings: [],
        ingestion: {
          version: 1,
          segmentEvidence: [
            {
              segmentId: nativeSegId,
              kind: "text",
              origin: "native",
              provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
            },
            aiEv,
          ],
          visualAssets: [
            {
              id: assetId,
              kind: "rendered-page",
              mimeType: "image/png",
              sha256: SHA_BASE,
              byteLength: 10_000,
              provenance: { kind: "pdf", pageNumber: 1, granularity: "page" },
            },
          ],
          auxiliaryContent: [],
          unresolvedVisuals: [],
        },
      };

      const result = resolveSourceContext([{ documentId: docId }], [doc]);
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const entry = result.context.sources[0]!;
      expect(entry.selectedSegments[0]!.text).toBe(identicalText);
      expect(entry.selectedSegments[1]!.text).toBe(identicalText);
      expect(entry.structuredContext?.segmentEvidence[0]!.origin).toBe("native");
      expect(entry.structuredContext?.segmentEvidence[1]!.origin).toBe("ai");
    });

    it("excludes PPTX speaker notes and DOCX floating text boxes from document-level SourceContext (OBS-P04-006)", () => {
      const pptxDocId = "e2000003-000a-4a01-8a01-0000000000a1";
      const pptxSegId = "e2000003-000a-4a11-9a11-0000000000a1";
      const pptxNotesAuxId = "e2000003-000a-4a31-8a31-0000000000a1";
      const docxDocId = "e2000004-000a-4a01-8a01-0000000000a1";
      const docxSegId = "e2000004-000a-4a11-9a11-0000000000a1";
      const docxTextboxAuxId = "e2000004-000a-4a31-8a31-0000000000a1";

      const pptxDoc: SourceDocument = {
        id: pptxDocId,
        fileName: "Synthetic-SlidesWithNotes.pptx",
        format: "pptx",
        status: "ready",
        segments: [
          {
            id: pptxSegId,
            text: "Slide 2 primary bullet point from ordinary slide text box.",
            locator: { kind: "pptx-slide", slideNumber: 2 },
          },
        ],
        warnings: [],
        ingestion: {
          version: 1,
          segmentEvidence: [
            {
              segmentId: pptxSegId,
              kind: "text",
              origin: "native",
              provenance: {
                kind: "pptx",
                slideNumber: 2,
                section: "slide",
                granularity: "structural-element",
                shapeId: "sp-4",
                shapeName: "TextBox 1",
                sourcePart: "ppt/slides/slide2.xml",
              },
            },
          ],
          visualAssets: [],
          auxiliaryContent: [
            {
              id: pptxNotesAuxId,
              kind: "speaker-notes",
              text: "SPEAKER_NOTE_SECRET_R1: Do not reveal exam answer during lecture.",
              origin: "native",
              provenance: {
                kind: "pptx",
                slideNumber: 2,
                section: "speaker-notes",
                granularity: "slide",
                sourcePart: "ppt/notesSlides/notesSlide2.xml",
              },
            },
          ],
          unresolvedVisuals: [],
        },
      };

      const docxDoc: SourceDocument = {
        id: docxDocId,
        fileName: "Synthetic-DocxWithFloatingTextbox.docx",
        format: "docx",
        status: "ready",
        segments: [
          {
            id: docxSegId,
            text: "Ordinary DOCX body paragraph.",
            locator: { kind: "docx-paragraph", paragraphNumber: 1 },
          },
        ],
        warnings: [],
        ingestion: {
          version: 1,
          segmentEvidence: [
            {
              segmentId: docxSegId,
              kind: "text",
              origin: "native",
              provenance: {
                kind: "docx",
                granularity: "structural-element",
                section: "body",
                elementId: "w:p[1]",
                paragraphNumber: 1,
                sourcePart: "word/document.xml",
              },
            },
          ],
          visualAssets: [],
          auxiliaryContent: [
            {
              id: docxTextboxAuxId,
              kind: "other",
              text: "FLOATING_TEXTBOX_SECRET_R1: Side callout with ambiguous reading order.",
              origin: "native",
              provenance: {
                kind: "docx",
                granularity: "structural-element",
                section: "textbox",
                elementId: "w:txbxContent[1]/w:p[1]",
                sourcePart: "word/document.xml",
              },
            },
          ],
          unresolvedVisuals: [],
        },
      };

      const result = resolveSourceContext(
        [{ documentId: pptxDocId }, { documentId: docxDocId }],
        [pptxDoc, docxDoc],
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const serialized = JSON.stringify(result.context);
      expect(serialized).toContain("Slide 2 primary bullet point");
      expect(serialized).toContain("Ordinary DOCX body paragraph.");
      expect(serialized).not.toContain("SPEAKER_NOTE_SECRET_R1");
      expect(serialized).not.toContain("FLOATING_TEXTBOX_SECRET_R1");
    });
  });
});
