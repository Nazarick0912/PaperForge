import { z } from "zod";
import {
  SourceIngestionDetailsSchema,
  type SourceDetailedProvenance,
  type SourceVisualAsset,
} from "./source-ingestion.js";
import {
  ExtractionStatusSchema,
  ExtractionWarningCodeSchema,
  ExtractionWarningSchema,
  FORMAT_LOCATOR_KIND,
  SourceDocumentFormatSchema,
  SourceLocatorSchema,
  SourceReferenceSchema,
  SourceSegmentSchema,
  UuidV4Schema,
  nonWhitespaceString,
  normalizeUuid,
  type ExtractionStatus,
  type ExtractionWarning,
  type ExtractionWarningCode,
  type SourceDocumentFormat,
  type SourceLocator,
  type SourceReference,
  type SourceSegment,
} from "./source-primitives.js";
import { formatValidatedSegmentEvidenceText } from "./source-projection.js";

export {
  ExtractionStatusSchema,
  ExtractionWarningCodeSchema,
  ExtractionWarningSchema,
  SourceDocumentFormatSchema,
  SourceLocatorSchema,
  SourceReferenceSchema,
  SourceSegmentSchema,
  type ExtractionStatus,
  type ExtractionWarning,
  type ExtractionWarningCode,
  type SourceDocumentFormat,
  type SourceLocator,
  type SourceReference,
  type SourceSegment,
};

const COMPATIBLE_UNRESOLVED_VISUAL_WARNING_CODES = new Set<ExtractionWarningCode>([
  "OMITTED_VISUAL_CONTENT",
  "UNREADABLE_CONTENT",
  "LAYOUT_UNCERTAIN",
  "OTHER_LIMITATION",
]);

function checkLocatorProvenanceAgreement(
  locator: SourceLocator,
  provenance: SourceDetailedProvenance,
): string | null {
  if (locator.kind === "pdf-page" && provenance.kind === "pdf") {
    if (locator.pageNumber !== provenance.pageNumber) {
      return `Detailed PDF provenance pageNumber (${provenance.pageNumber}) disagrees with canonical locator pageNumber (${locator.pageNumber})`;
    }
    return null;
  }

  if (locator.kind === "pptx-slide" && provenance.kind === "pptx") {
    if (locator.slideNumber !== provenance.slideNumber) {
      return `Detailed PPTX provenance slideNumber (${provenance.slideNumber}) disagrees with canonical locator slideNumber (${locator.slideNumber})`;
    }
    return null;
  }

  if (locator.kind === "docx-paragraph" && provenance.kind === "docx") {
    if (provenance.section !== "body") {
      return `Canonical docx-paragraph locator (${locator.paragraphNumber}) requires DOCX provenance section "body", not "${provenance.section}"`;
    }
    if (
      provenance.paragraphNumber !== undefined &&
      provenance.paragraphNumber !== locator.paragraphNumber
    ) {
      return `Detailed DOCX provenance paragraphNumber (${provenance.paragraphNumber}) disagrees with canonical locator paragraphNumber (${locator.paragraphNumber})`;
    }
    return null;
  }

  return null;
}

function getAssetParentId(asset: SourceVisualAsset): string | undefined {
  if (asset.kind === "derived-image") {
    return asset.derivedFrom.assetId;
  }
  if (asset.kind === "rendered-region") {
    return asset.derivedFrom?.assetId;
  }
  return undefined;
}

export const SourceDocumentSchema = z
  .strictObject({
    id: UuidV4Schema,
    fileName: nonWhitespaceString("File name must contain non-whitespace text"),
    format: SourceDocumentFormatSchema,
    status: ExtractionStatusSchema,
    segments: z.array(SourceSegmentSchema),
    warnings: z.array(ExtractionWarningSchema),
    ingestion: SourceIngestionDetailsSchema.optional(),
  })
  .superRefine((doc, ctx) => {
    const expectedLocatorKind = FORMAT_LOCATOR_KIND[doc.format];
    const normalizedDocId = normalizeUuid(doc.id);
    const segmentByKey = new Map<string, { index: number; segment: SourceSegment }>();

    for (let index = 0; index < doc.segments.length; index += 1) {
      const segment = doc.segments[index];
      if (!segment) {
        continue;
      }

      const normalizedSegmentId = normalizeUuid(segment.id);
      if (segmentByKey.has(normalizedSegmentId)) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", index, "id"],
          message: `Duplicate segment ID "${segment.id}" is not allowed within a SourceDocument`,
        });
      } else {
        segmentByKey.set(normalizedSegmentId, { index, segment });
      }

      if (segment.locator && segment.locator.kind !== expectedLocatorKind) {
        ctx.addIssue({
          code: "custom",
          path: ["segments", index, "locator", "kind"],
          message: `Segment locator kind "${segment.locator.kind}" is incompatible with document format "${doc.format}" (expected "${expectedLocatorKind}")`,
        });
      }
    }

    let hasNoUsableTextWarning = false;

    for (let index = 0; index < doc.warnings.length; index += 1) {
      const warning = doc.warnings[index];
      if (!warning) {
        continue;
      }

      if (warning.locator && warning.locator.kind !== expectedLocatorKind) {
        ctx.addIssue({
          code: "custom",
          path: ["warnings", index, "locator", "kind"],
          message: `Warning locator kind "${warning.locator.kind}" is incompatible with document format "${doc.format}" (expected "${expectedLocatorKind}")`,
        });
      }

      if (warning.code === "NO_USABLE_TEXT") {
        hasNoUsableTextWarning = true;
        if (doc.status === "ready" || doc.status === "partial") {
          ctx.addIssue({
            code: "custom",
            path: ["warnings", index, "code"],
            message: `NO_USABLE_TEXT warning is forbidden on a "${doc.status}" SourceDocument`,
          });
        }
      }
    }

    if (doc.status === "ready") {
      if (doc.segments.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["segments"],
          message: 'A "ready" SourceDocument must contain at least one readable segment',
        });
      }
      if (doc.warnings.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["warnings"],
          message: 'A "ready" SourceDocument must contain zero warnings',
        });
      }
    } else if (doc.status === "partial") {
      if (doc.segments.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["segments"],
          message: 'A "partial" SourceDocument must contain at least one readable segment',
        });
      }
      if (doc.warnings.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["warnings"],
          message: 'A "partial" SourceDocument must contain at least one extraction warning',
        });
      }
    } else {
      // doc.status === "unusable"
      if (doc.segments.length > 0) {
        ctx.addIssue({
          code: "custom",
          path: ["segments"],
          message: 'An "unusable" SourceDocument must contain zero segments',
        });
      }
      if (doc.warnings.length === 0 || !hasNoUsableTextWarning) {
        ctx.addIssue({
          code: "custom",
          path: ["warnings"],
          message: 'An "unusable" SourceDocument must include at least one NO_USABLE_TEXT warning',
        });
      }
    }

    if (doc.ingestion === undefined) {
      return;
    }

    const { segmentEvidence, visualAssets, auxiliaryContent, unresolvedVisuals } = doc.ingestion;

    // 1. Visual asset uniqueness, format compatibility, derivation targets, and cycle detection.
    const assetByKey = new Map<string, { index: number; asset: SourceVisualAsset }>();
    for (let index = 0; index < visualAssets.length; index += 1) {
      const asset = visualAssets[index];
      if (!asset) {
        continue;
      }

      const normalizedAssetId = normalizeUuid(asset.id);
      if (assetByKey.has(normalizedAssetId)) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "visualAssets", index, "id"],
          message: `Duplicate visual asset ID "${asset.id}" is not allowed within a SourceDocument`,
        });
      } else if (normalizedAssetId === normalizedDocId || segmentByKey.has(normalizedAssetId)) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "visualAssets", index, "id"],
          message: `Visual asset ID "${asset.id}" collides with an existing document or segment ID`,
        });
      } else {
        assetByKey.set(normalizedAssetId, { index, asset });
      }

      if (asset.provenance.kind !== doc.format) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "visualAssets", index, "provenance", "kind"],
          message: `Visual asset provenance kind "${asset.provenance.kind}" is incompatible with document format "${doc.format}"`,
        });
      }
    }

    for (let index = 0; index < visualAssets.length; index += 1) {
      const asset = visualAssets[index];
      if (!asset) {
        continue;
      }
      const parentId = getAssetParentId(asset);
      if (parentId === undefined) {
        continue;
      }
      const normalizedAssetId = normalizeUuid(asset.id);
      const normalizedParentId = normalizeUuid(parentId);
      if (normalizedParentId === normalizedAssetId) {
        continue;
      }
      if (!assetByKey.has(normalizedParentId)) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "visualAssets", index, "derivedFrom", "assetId"],
          message: `Derived visual asset "${asset.id}" references nonexistent parent asset "${parentId}"`,
        });
      }
    }

    // Iterative non-recursive cycle detection across visual-asset derivations (O(N)).
    const visitState = new Map<string, 1 | 2>();
    for (let index = 0; index < visualAssets.length; index += 1) {
      const asset = visualAssets[index];
      if (!asset) {
        continue;
      }
      const startKey = normalizeUuid(asset.id);
      if (visitState.get(startKey) === 2) {
        continue;
      }

      const chainKeys: string[] = [];
      let currentKey: string | undefined = startKey;

      while (currentKey !== undefined) {
        const state = visitState.get(currentKey);
        if (state === 2) {
          break;
        }
        if (state === 1) {
          ctx.addIssue({
            code: "custom",
            path: ["ingestion", "visualAssets", index, "derivedFrom", "assetId"],
            message: `Visual asset derivation cycle detected involving asset "${asset.id}"`,
          });
          break;
        }

        visitState.set(currentKey, 1);
        chainKeys.push(currentKey);

        const currentEntry = assetByKey.get(currentKey);
        const parentId = currentEntry ? getAssetParentId(currentEntry.asset) : undefined;
        if (parentId === undefined) {
          break;
        }
        const parentKey = normalizeUuid(parentId);
        if (parentKey === currentKey || !assetByKey.has(parentKey)) {
          break;
        }
        currentKey = parentKey;
      }

      for (const visitedKey of chainKeys) {
        visitState.set(visitedKey, 2);
      }
    }

    // 2. Segment evidence 1:1 cardinality, canonical ordering, provenance, assets, and projection.
    const seenEvidenceSegmentKeys = new Set<string>();
    let hasEvidenceMembershipError = false;

    for (let index = 0; index < segmentEvidence.length; index += 1) {
      const evidence = segmentEvidence[index];
      if (!evidence) {
        continue;
      }

      const normalizedSegmentId = normalizeUuid(evidence.segmentId);
      if (seenEvidenceSegmentKeys.has(normalizedSegmentId)) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "segmentEvidence", index, "segmentId"],
          message: `Duplicate evidence record for segment "${evidence.segmentId}" is not allowed`,
        });
        hasEvidenceMembershipError = true;
      } else {
        seenEvidenceSegmentKeys.add(normalizedSegmentId);
      }

      const matchedSegment = segmentByKey.get(normalizedSegmentId);
      if (!matchedSegment) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "segmentEvidence", index, "segmentId"],
          message: `Evidence record references nonexistent canonical segment "${evidence.segmentId}"`,
        });
        hasEvidenceMembershipError = true;
      }

      if (evidence.provenance.kind !== doc.format) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "segmentEvidence", index, "provenance", "kind"],
          message: `Evidence provenance kind "${evidence.provenance.kind}" is incompatible with document format "${doc.format}"`,
        });
      }

      if (evidence.visualAssetIds !== undefined) {
        for (let assetIdx = 0; assetIdx < evidence.visualAssetIds.length; assetIdx += 1) {
          const assetId = evidence.visualAssetIds[assetIdx];
          if (assetId !== undefined && !assetByKey.has(normalizeUuid(assetId))) {
            ctx.addIssue({
              code: "custom",
              path: ["ingestion", "segmentEvidence", index, "visualAssetIds", assetIdx],
              message: `Evidence references nonexistent visual asset "${assetId}"`,
            });
          }
        }
      }

      if (matchedSegment) {
        if (
          matchedSegment.segment.locator !== undefined &&
          evidence.provenance.kind === doc.format
        ) {
          const mismatch = checkLocatorProvenanceAgreement(
            matchedSegment.segment.locator,
            evidence.provenance,
          );
          if (mismatch !== null) {
            ctx.addIssue({
              code: "custom",
              path: ["ingestion", "segmentEvidence", index, "provenance"],
              message: mismatch,
            });
          }
        }

        if (!(evidence.kind === "text" && evidence.origin === "native")) {
          const expectedProjection = formatValidatedSegmentEvidenceText(evidence);
          if (matchedSegment.segment.text !== expectedProjection) {
            ctx.addIssue({
              code: "custom",
              path: ["segments", matchedSegment.index, "text"],
              message: `Canonical text for segment "${matchedSegment.segment.id}" does not match the deterministic projection of its "${evidence.kind}" evidence`,
            });
          }
        }
      }
    }

    for (const segment of doc.segments) {
      if (!seenEvidenceSegmentKeys.has(normalizeUuid(segment.id))) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "segmentEvidence"],
          message: `Enriched SourceDocument is missing an evidence record for canonical segment "${segment.id}"`,
        });
        hasEvidenceMembershipError = true;
      }
    }

    if (!hasEvidenceMembershipError && segmentEvidence.length === doc.segments.length) {
      for (let index = 0; index < doc.segments.length; index += 1) {
        const segment = doc.segments[index];
        const evidence = segmentEvidence[index];
        if (
          segment &&
          evidence &&
          normalizeUuid(evidence.segmentId) !== normalizeUuid(segment.id)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["ingestion", "segmentEvidence", index, "segmentId"],
            message: `segmentEvidence[${index}] must align with canonical segments[${index}] order (expected "${segment.id}", received "${evidence.segmentId}")`,
          });
        }
      }
    }

    // 3. Auxiliary content isolation, identity uniqueness, provenance, and asset references.
    const seenAuxiliaryKeys = new Set<string>();
    for (let index = 0; index < auxiliaryContent.length; index += 1) {
      const auxiliary = auxiliaryContent[index];
      if (!auxiliary) {
        continue;
      }

      const normalizedAuxId = normalizeUuid(auxiliary.id);
      if (seenAuxiliaryKeys.has(normalizedAuxId)) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "auxiliaryContent", index, "id"],
          message: `Duplicate auxiliary content ID "${auxiliary.id}" is not allowed`,
        });
      } else if (
        normalizedAuxId === normalizedDocId ||
        segmentByKey.has(normalizedAuxId) ||
        assetByKey.has(normalizedAuxId)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "auxiliaryContent", index, "id"],
          message: `Auxiliary content ID "${auxiliary.id}" collides with an existing document, segment, or visual asset ID`,
        });
      } else {
        seenAuxiliaryKeys.add(normalizedAuxId);
      }

      if (auxiliary.provenance.kind !== doc.format) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "auxiliaryContent", index, "provenance", "kind"],
          message: `Auxiliary content provenance kind "${auxiliary.provenance.kind}" is incompatible with document format "${doc.format}"`,
        });
      }

      if (auxiliary.visualAssetIds !== undefined) {
        for (let assetIdx = 0; assetIdx < auxiliary.visualAssetIds.length; assetIdx += 1) {
          const assetId = auxiliary.visualAssetIds[assetIdx];
          if (assetId !== undefined && !assetByKey.has(normalizeUuid(assetId))) {
            ctx.addIssue({
              code: "custom",
              path: ["ingestion", "auxiliaryContent", index, "visualAssetIds", assetIdx],
              message: `Auxiliary content references nonexistent visual asset "${assetId}"`,
            });
          }
        }
      }
    }

    // 4. Unresolved meaningful visual records, warning association, and status consistency.
    if (unresolvedVisuals.length > 0 && doc.status === "ready") {
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: 'A "ready" SourceDocument cannot contain unresolved meaningful visual content',
      });
    }

    const seenUnresolvedKeys = new Set<string>();
    for (let index = 0; index < unresolvedVisuals.length; index += 1) {
      const unresolved = unresolvedVisuals[index];
      if (!unresolved) {
        continue;
      }

      const normalizedUnresolvedId = normalizeUuid(unresolved.id);
      if (seenUnresolvedKeys.has(normalizedUnresolvedId)) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "unresolvedVisuals", index, "id"],
          message: `Duplicate unresolved visual ID "${unresolved.id}" is not allowed`,
        });
      } else if (
        normalizedUnresolvedId === normalizedDocId ||
        segmentByKey.has(normalizedUnresolvedId) ||
        assetByKey.has(normalizedUnresolvedId) ||
        seenAuxiliaryKeys.has(normalizedUnresolvedId)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "unresolvedVisuals", index, "id"],
          message: `Unresolved visual ID "${unresolved.id}" collides with another entity ID in the SourceDocument`,
        });
      } else {
        seenUnresolvedKeys.add(normalizedUnresolvedId);
      }

      if (unresolved.provenance.kind !== doc.format) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "unresolvedVisuals", index, "provenance", "kind"],
          message: `Unresolved visual provenance kind "${unresolved.provenance.kind}" is incompatible with document format "${doc.format}"`,
        });
      }

      if (unresolved.visualAssetIds !== undefined) {
        for (let assetIdx = 0; assetIdx < unresolved.visualAssetIds.length; assetIdx += 1) {
          const assetId = unresolved.visualAssetIds[assetIdx];
          if (assetId !== undefined && !assetByKey.has(normalizeUuid(assetId))) {
            ctx.addIssue({
              code: "custom",
              path: ["ingestion", "unresolvedVisuals", index, "visualAssetIds", assetIdx],
              message: `Unresolved visual references nonexistent visual asset "${assetId}"`,
            });
          }
        }
      }

      const linkedWarning = doc.warnings[unresolved.warningIndex];
      if (!linkedWarning) {
        ctx.addIssue({
          code: "custom",
          path: ["ingestion", "unresolvedVisuals", index, "warningIndex"],
          message: `Unresolved visual warningIndex (${unresolved.warningIndex}) does not reference an existing canonical warning`,
        });
      } else {
        if (!COMPATIBLE_UNRESOLVED_VISUAL_WARNING_CODES.has(linkedWarning.code)) {
          ctx.addIssue({
            code: "custom",
            path: ["ingestion", "unresolvedVisuals", index, "warningIndex"],
            message: `Warning code "${linkedWarning.code}" at warnings[${unresolved.warningIndex}] is not compatible with unresolved visual content`,
          });
        }
        if (linkedWarning.locator !== undefined && unresolved.provenance.kind === doc.format) {
          const mismatch = checkLocatorProvenanceAgreement(
            linkedWarning.locator,
            unresolved.provenance,
          );
          if (mismatch !== null) {
            ctx.addIssue({
              code: "custom",
              path: ["ingestion", "unresolvedVisuals", index, "provenance"],
              message: mismatch,
            });
          }
        }
      }
    }
  });

export type SourceDocument = z.infer<typeof SourceDocumentSchema>;

export function sourceReferenceResolves(
  reference: SourceReference,
  document: SourceDocument,
): boolean {
  if (normalizeUuid(reference.documentId) !== normalizeUuid(document.id)) {
    return false;
  }

  if (reference.segmentId === undefined) {
    return true;
  }

  const targetSegmentId = normalizeUuid(reference.segmentId);
  return document.segments.some((segment) => normalizeUuid(segment.id) === targetSegmentId);
}
