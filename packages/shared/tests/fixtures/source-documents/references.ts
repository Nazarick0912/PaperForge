import type { SourceReference } from "../../../src/index.js";
import { FIXTURE_IDS } from "./ids.js";

/**
 * Fixture G — Representative SourceReference cases covering valid document-level and
 * segment-level resolution as well as non-resolving reference failure modes.
 */
export const sourceReferenceFixtures = {
  validDocumentLevel: {
    documentId: FIXTURE_IDS.readablePdf.documentId,
  } satisfies SourceReference,

  validSegmentLevel: {
    documentId: FIXTURE_IDS.readablePdf.documentId,
    segmentId: FIXTURE_IDS.readablePdf.segment2Id,
  } satisfies SourceReference,

  incorrectDocument: {
    documentId: FIXTURE_IDS.unknown.documentId,
  } satisfies SourceReference,

  nonexistentSegment: {
    documentId: FIXTURE_IDS.readablePdf.documentId,
    segmentId: FIXTURE_IDS.unknown.segmentId,
  } satisfies SourceReference,

  segmentFromAnotherDocument: {
    documentId: FIXTURE_IDS.readablePdf.documentId,
    segmentId: FIXTURE_IDS.readablePptx.segment1Id,
  } satisfies SourceReference,
} as const;
