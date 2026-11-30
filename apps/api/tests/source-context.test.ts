import {
  SourceDocumentSchema,
  sourceReferenceResolves,
  type SourceDocument,
  type SourceReference,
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
});
