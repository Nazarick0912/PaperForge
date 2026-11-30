import type { SourceReferenceList } from "../../../src/index.js";
import { FIXTURE_IDS } from "../source-documents/index.js";
import { ASSESSMENT_FIXTURE_IDS } from "./ids.js";

/**
 * Structurally valid SourceReferenceList fixtures demonstrating reuse of PF-02.2 SourceReference contracts.
 */
export const validSourceReferenceListFixtures = {
  empty: [] satisfies SourceReferenceList,

  singleDocumentLevel: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
    },
  ] satisfies SourceReferenceList,

  documentAndSegmentsFromSameSource: [
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
    },
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment1Id,
    },
    {
      documentId: FIXTURE_IDS.readablePdf.documentId,
      segmentId: FIXTURE_IDS.readablePdf.segment3Id,
    },
  ] satisfies SourceReferenceList,

  multiDocumentReferences: [
    {
      documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId,
      segmentId: ASSESSMENT_FIXTURE_IDS.hexSources.segOneId,
    },
    {
      documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docBetaId,
      segmentId: ASSESSMENT_FIXTURE_IDS.hexSources.segOneId,
    },
    {
      documentId: FIXTURE_IDS.readableDocx.documentId,
      segmentId: FIXTURE_IDS.readableDocx.segment2Id,
    },
  ] satisfies SourceReferenceList,
} as const;

/**
 * Invalid SourceReferenceList cases exercising duplicate-pair rejection (including genuine hex-letter UUID casing differences).
 */
export const invalidSourceReferenceListExamples = {
  duplicateDocumentLevel: [
    { documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId },
    { documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId },
  ],

  duplicateSegmentLevel: [
    {
      documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId,
      segmentId: ASSESSMENT_FIXTURE_IDS.hexSources.segOneId,
    },
    {
      documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId,
      segmentId: ASSESSMENT_FIXTURE_IDS.hexSources.segOneId,
    },
  ],

  caseVariantDuplicateDocumentLevel: [
    { documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId.toLowerCase() },
    { documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId.toUpperCase() },
  ],

  caseVariantDuplicateSegmentLevel: [
    {
      documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId.toLowerCase(),
      segmentId: ASSESSMENT_FIXTURE_IDS.hexSources.segTwoId.toLowerCase(),
    },
    {
      documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId.toUpperCase(),
      segmentId: ASSESSMENT_FIXTURE_IDS.hexSources.segTwoId.toUpperCase(),
    },
  ],

  omittedVsExplicitUndefinedSegmentDuplicate: [
    { documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId },
    { documentId: ASSESSMENT_FIXTURE_IDS.hexSources.docAlphaId, segmentId: undefined },
  ],
} as const;
