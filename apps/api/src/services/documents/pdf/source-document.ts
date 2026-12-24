import { randomUUID } from "node:crypto";
import {
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceDocumentSchema,
  type ExtractionStatus,
  type ExtractionWarning,
  type SourceDocument,
  type SourceEvidenceExtractionLoss,
  type SourcePdfProvenance,
  type SourceSegment,
  type SourceSegmentEvidence,
  type UnresolvedSourceVisual,
  type UnresolvedSourceVisualReasonCode,
} from "@paperforge/shared";
import { NO_READING_NEEDED_PREFIX } from "../source-markers.js";
import { ServiceError } from "../../errors.js";
import { isStrictNormalizedBox } from "./geometry.js";
import type {
  PageVisualDetectionOutput,
  PageVisualInputs,
  ProposedVisualRegion,
  VisualRegionKind,
  WorkerPlannedPageGeometry,
} from "./types.js";
import type {
  PlannedPdfVisualRenderTarget,
  RenderPlannedPdfVisualsOutput,
} from "./visual-renderer.js";

function mintDisjointUuid(usedIds: Set<string>): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = randomUUID();
    const key = id.toLowerCase();
    if (!usedIds.has(key)) {
      usedIds.add(key);
      return id;
    }
  }
  throw new ServiceError("INTERNAL_ERROR", "Unable to generate a unique UUID v4 identity.");
}

function describeVisualRegionKind(kind: VisualRegionKind): string {
  switch (kind) {
    case "embedded-image":
      return "Embedded raster image";
    case "vector-graphic":
      return "Vector diagram or graphic";
    case "table":
      return "Grid-like table region";
    case "equation-candidate":
      return "Visual mathematical expression candidate";
    case "mixed-visual":
      return "Mixed visual graphic region";
    case "uncertain":
      return "Uncertain visual region retained conservatively";
    case "full-page":
      return "Full-page visual content";
    case "decorative":
      return "Decorative element";
  }
}

function buildRegionExplanation(region: ProposedVisualRegion, pageNumber: number): string {
  const kindLabel = describeVisualRegionKind(region.kind);
  const captionSuffix = region.nearbyCaption
    ? ` near caption "${region.nearbyCaption.slice(0, 100)}"`
    : "";
  return `${kindLabel} detected on page ${pageNumber}${captionSuffix}; retained unresolved because native-only PDF extraction does not invoke visual or multimodal recovery.`;
}

function mapEscalationCauseToReasonAndWarning(
  cause: PageVisualDetectionOutput["escalationCause"],
): {
  readonly reasonCode: UnresolvedSourceVisualReasonCode;
  readonly warningCode: "OMITTED_VISUAL_CONTENT" | "UNREADABLE_CONTENT";
} {
  switch (cause) {
    case "processing-limit":
      return {
        reasonCode: "PROCESSING_LIMIT_EXCEEDED",
        warningCode: "OMITTED_VISUAL_CONTENT",
      };
    case "unsupported-visual":
      return {
        reasonCode: "UNSUPPORTED_VISUAL_STRUCTURE",
        warningCode: "OMITTED_VISUAL_CONTENT",
      };
    case "unreadable-text":
      return {
        reasonCode: "UNREADABLE_SOURCE",
        warningCode: "UNREADABLE_CONTENT",
      };
    case "visual-processing-disabled":
    case "none":
      return {
        reasonCode: "VISUAL_PROCESSING_DISABLED",
        warningCode: "OMITTED_VISUAL_CONTENT",
      };
  }
}

function deduplicateStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Constructs and strictly validates a canonical PF-04.2 `SourceDocument` from single-pass
 * native PDF text and document-level visual detection outputs.
 *
 * Guarantees:
 * - Fresh, mutually disjoint UUID v4 identities across document, segments, and unresolved visuals.
 * - Strict 1:1 canonical ordering between `segments` and `ingestion.segmentEvidence`.
 * - Empty `visualAssets` (physical visual asset persistence is deferred to PF-04.4).
 * - Zero AI-derived or mock-derived canonical evidence.
 * - Honest `ready` / `partial` / `unusable` status matching accepted PF-04.2 invariants.
 */
export interface BuiltNativePdfSourceDocument {
  readonly document: SourceDocument;
  readonly renderPages: readonly WorkerPlannedPageGeometry[];
  readonly renderTargets: readonly PlannedPdfVisualRenderTarget[];
}

export function buildNativePdfSourceDocument(params: {
  readonly fileName: string;
  readonly pageInputs: readonly PageVisualInputs[];
  readonly detections: readonly PageVisualDetectionOutput[];
}): SourceDocument {
  return buildNativePdfSourceDocumentWithRenderPlan(params).document;
}

export function buildNativePdfSourceDocumentWithRenderPlan(params: {
  readonly fileName: string;
  readonly pageInputs: readonly PageVisualInputs[];
  readonly detections: readonly PageVisualDetectionOutput[];
  readonly nativeOnly?: boolean;
}): BuiltNativePdfSourceDocument {
  const { fileName, pageInputs, detections } = params;

  if (pageInputs.length !== detections.length) {
    throw new ServiceError(
      "INTERNAL_ERROR",
      "Page extraction inputs and visual detection outputs are misaligned.",
    );
  }

  const usedIds = new Set<string>();
  const documentId = mintDisjointUuid(usedIds);

  const segments: SourceSegment[] = [];
  const segmentEvidence: SourceSegmentEvidence[] = [];
  const warnings: ExtractionWarning[] = [];
  const unresolvedVisuals: UnresolvedSourceVisual[] = [];
  const renderPagesByNumber = new Map<number, WorkerPlannedPageGeometry>();
  const renderTargets: PlannedPdfVisualRenderTarget[] = [];

  const registerPlannedPageGeometry = (pageInput: PageVisualInputs): boolean => {
    if (
      pageInput.displayedWidthPt === undefined ||
      pageInput.displayedWidthPt <= 0 ||
      pageInput.displayedHeightPt === undefined ||
      pageInput.displayedHeightPt <= 0
    ) {
      return false;
    }
    if (!renderPagesByNumber.has(pageInput.pageNumber)) {
      renderPagesByNumber.set(pageInput.pageNumber, {
        pageNumber: pageInput.pageNumber,
        displayedWidthPt: pageInput.displayedWidthPt,
        displayedHeightPt: pageInput.displayedHeightPt,
        rotationDegrees: pageInput.rotationDegrees ?? 0,
        ...(pageInput.renderScale !== undefined ? { renderScale: pageInput.renderScale } : {}),
      });
    }
    return true;
  };

  const addWarning = (warning: ExtractionWarning): number => {
    warnings.push(warning);
    return warnings.length - 1;
  };

  let anySegmentHasExtractionLoss = false;
  let blankPageCount = 0;

  for (let i = 0; i < pageInputs.length; i += 1) {
    const pageInput = pageInputs[i]!;
    const detection = detections[i]!;
    const pageNumber = pageInput.pageNumber;
    const pageLocator = { kind: "pdf-page" as const, pageNumber };

    if (detection.pageRouting === "blank-page") {
      blankPageCount += 1;
      continue;
    }

    // 1. Page-level native text warnings (only emitted when actual text conditions occur)
    const hasProvenanceLoss = pageInput.nativeTextBlocks.some((b) => b.hasProvenanceLoss);
    const hasCorruptedText = pageInput.nativeTextBlocks.some((b) => b.hasCorruptedChars);

    const provenanceLossWarningIndex = hasProvenanceLoss
      ? addWarning({
          code: "PROVENANCE_UNAVAILABLE",
          message: `Reliable region bounds could not be established for some native text on page ${pageNumber}; retained at page-level provenance.`,
          locator: pageLocator,
        })
      : undefined;

    const unreadableTextWarningIndex = hasCorruptedText
      ? addWarning({
          code: "UNREADABLE_CONTENT",
          message: `Native text on page ${pageNumber} contains replacement or Private Use Area characters indicating broken or missing font Unicode mappings.`,
          locator: pageLocator,
        })
      : undefined;

    if (pageInput.readingOrderUncertain) {
      addWarning({
        code: "LAYOUT_UNCERTAIN",
        message:
          pageInput.readingOrderReason ??
          `Material reading-order uncertainty detected in native text layout on page ${pageNumber}.`,
        locator: pageLocator,
      });
    }

    if (pageInput.renderClampedNote) {
      addWarning({
        code: "OTHER_LIMITATION",
        message: pageInput.renderClampedNote,
        locator: pageLocator,
      });
    }

    // 2. Canonical native text segments + 1:1 native text evidence
    for (const block of pageInput.nativeTextBlocks) {
      const segmentId = mintDisjointUuid(usedIds);
      segments.push({
        id: segmentId,
        text: block.text,
        locator: pageLocator,
      });

      const provenance: SourcePdfProvenance =
        !block.hasProvenanceLoss && isStrictNormalizedBox(block.bounds)
          ? {
              kind: "pdf",
              pageNumber,
              granularity: "region",
              regionId: block.id,
              bounds: block.bounds,
            }
          : {
              kind: "pdf",
              pageNumber,
              granularity: "page",
            };

      const extractionLosses: SourceEvidenceExtractionLoss[] = [];
      if (block.hasProvenanceLoss && provenanceLossWarningIndex !== undefined) {
        extractionLosses.push({
          reason: "provenance-loss",
          explanation:
            "Reliable normalized bounding coordinates could not be established for this text block; page-level provenance was preserved.",
          warningIndex: provenanceLossWarningIndex,
        });
      }
      if (block.hasCorruptedChars && unreadableTextWarningIndex !== undefined) {
        extractionLosses.push({
          reason: "unreadable-content",
          explanation: `Native text block contains ${block.corruptedCharCount} replacement or Private Use Area glyph(s) whose original Unicode text could not be decoded.`,
          warningIndex: unreadableTextWarningIndex,
        });
      }

      if (extractionLosses.length > 0) {
        anySegmentHasExtractionLoss = true;
      }

      segmentEvidence.push({
        segmentId,
        kind: "text",
        origin: "native",
        provenance,
        ...(pageInput.readingOrderUncertain
          ? {
              uncertainty: {
                level: "medium" as const,
                notes: [
                  pageInput.readingOrderReason ??
                    `Reading order on page ${pageNumber} may be affected by multi-column or non-monotonic PDF text stream ordering.`,
                ],
              },
            }
          : {}),
        ...(extractionLosses.length > 0 ? { extractionLosses } : {}),
      });
    }

    // 3. Meaningful unresolved visual content records linked via zero-based warningIndex
    if (
      detection.pageRouting === "full-page-vision" ||
      detection.pageRouting === "native-plus-full-page"
    ) {
      const { reasonCode, warningCode } = mapEscalationCauseToReasonAndWarning(
        detection.escalationCause,
      );

      let warningIndex: number;
      if (warningCode === "UNREADABLE_CONTENT" && unreadableTextWarningIndex !== undefined) {
        warningIndex = unreadableTextWarningIndex;
      } else {
        const summary =
          detection.routingReasons[0] ??
          `Page ${pageNumber} contains unresolved visual content requiring visual recovery.`;
        warningIndex = addWarning({
          code: warningCode,
          message: `Page ${pageNumber}: ${summary}`,
          locator: pageLocator,
        });
      }

      const limitations = deduplicateStrings(detection.limitations);
      const explanationBase =
        detection.routingReasons.join(" ") ||
        `Page ${pageNumber} contains meaningful visual content not extracted in native-only mode.`;

      const decorations = [
        ...detection.embeddedImageCandidates,
        ...detection.vectorDrawingCandidates,
      ];
      const decorativeEndPage =
        params.nativeOnly &&
        (pageNumber === 1 || pageNumber === pageInputs.length) &&
        reasonCode === "VISUAL_PROCESSING_DISABLED" &&
        detection.pageRouting === "full-page-vision" &&
        !detection.tableCandidates.length &&
        (pageInput.hasVisibleInk === false ||
          (decorations.length > 0 && decorations.every((item) => item.isDecorativeCandidate)));
      const unresolvedId = mintDisjointUuid(usedIds);
      unresolvedVisuals.push({
        id: unresolvedId,
        reasonCode: decorativeEndPage ? "OTHER_LIMITATION" : reasonCode,
        explanation: decorativeEndPage
          ? NO_READING_NEEDED_PREFIX +
            " Only a blank background or repeated decoration was detected."
          : explanationBase,
        provenance: {
          kind: "pdf",
          pageNumber,
          granularity: "page",
        },
        ...(limitations.length > 0 ? { limitations } : {}),
        warningIndex,
      });

      const nonDecoImages = detection.embeddedImageCandidates.filter(
        (img) => !img.isDecorativeCandidate,
      );
      const singleScanImg =
        detection.pageRouting === "full-page-vision" &&
        nonDecoImages.length === 1 &&
        nonDecoImages[0]!.isFullPageCandidate
          ? nonDecoImages[0]
          : undefined;
      const singleFullScan =
        singleScanImg !== undefined &&
        singleScanImg.displayedDpiX !== undefined &&
        singleScanImg.displayedDpiY !== undefined &&
        singleScanImg.isAxisAligned !== undefined
          ? {
              displayedDpiX: singleScanImg.displayedDpiX,
              displayedDpiY: singleScanImg.displayedDpiY,
              isAxisAligned: singleScanImg.isAxisAligned,
              ...(singleScanImg.effectiveNativeDpi !== undefined
                ? { effectiveNativeDpi: singleScanImg.effectiveNativeDpi }
                : {}),
            }
          : undefined;

      if (registerPlannedPageGeometry(pageInput)) {
        renderTargets.push({
          unresolvedVisualId: unresolvedId,
          pageNumber,
          granularity: "page",
          ...(singleFullScan ? { nativeFullPageRaster: singleFullScan } : {}),
        });
      }
    } else if (detection.pageRouting === "native-plus-regions") {
      const activeRegions = detection.proposedVisualRegions.filter(
        (region) => region.includedForVision && !region.isDecorative,
      );
      if (activeRegions.length > 0) {
        const distinctKinds = [...new Set(activeRegions.map((r) => r.kind))].join(", ");
        const pageVisualWarningIndex = addWarning({
          code: "OMITTED_VISUAL_CONTENT",
          message: `Page ${pageNumber} contains ${activeRegions.length} unresolved meaningful visual region(s) [${distinctKinds}] omitted during native-only PDF extraction.`,
          locator: pageLocator,
        });

        const lowResMap = new Map<string, string>();
        for (const img of detection.embeddedImageCandidates) {
          if (img.lowResolutionWarning) {
            lowResMap.set(img.id, img.lowResolutionWarning);
          }
        }

        for (const region of activeRegions) {
          const regionLimitations: string[] = [];
          if (region.expansionNotes) {
            regionLimitations.push(...region.expansionNotes);
          }
          for (const candidateId of region.sourceCandidateIds) {
            const lowRes = lowResMap.get(candidateId);
            if (lowRes) {
              regionLimitations.push(lowRes);
            }
          }
          const dedupedLimitations = deduplicateStrings(regionLimitations);

          const detectedBounds =
            region.originalBbox !== undefined && isStrictNormalizedBox(region.originalBbox)
              ? region.originalBbox
              : isStrictNormalizedBox(region.bbox)
                ? region.bbox
                : undefined;
          const cropBounds = isStrictNormalizedBox(region.bbox) ? region.bbox : undefined;

          const provenance: SourcePdfProvenance =
            detectedBounds !== undefined
              ? {
                  kind: "pdf",
                  pageNumber,
                  granularity: "region",
                  regionId: region.id,
                  bounds: detectedBounds,
                }
              : {
                  kind: "pdf",
                  pageNumber,
                  granularity: "page",
                };

          const unresolvedId = mintDisjointUuid(usedIds);
          unresolvedVisuals.push({
            id: unresolvedId,
            reasonCode: "VISUAL_PROCESSING_DISABLED",
            explanation: buildRegionExplanation(region, pageNumber),
            provenance,
            ...(dedupedLimitations.length > 0 ? { limitations: dedupedLimitations } : {}),
            warningIndex: pageVisualWarningIndex,
          });

          if (registerPlannedPageGeometry(pageInput)) {
            if (detectedBounds !== undefined && cropBounds !== undefined) {
              renderTargets.push({
                unresolvedVisualId: unresolvedId,
                pageNumber,
                granularity: "region",
                regionId: region.id,
                detectedBounds,
                intendedCropBounds: cropBounds,
              });
            } else {
              renderTargets.push({
                unresolvedVisualId: unresolvedId,
                pageNumber,
                granularity: "page",
              });
            }
          }
        }
      }
    }
  }

  let status: ExtractionStatus;
  if (segments.length === 0) {
    const noUsableMessage =
      unresolvedVisuals.length > 0
        ? `No usable native text was extracted across ${pageInputs.length} page(s); ${unresolvedVisuals.length} unresolved visual page(s) or region(s) require visual recovery.`
        : blankPageCount === pageInputs.length && pageInputs.length > 0
          ? `Processed PDF contains ${pageInputs.length} blank page(s) with no extractable native text or visual content.`
          : "Processed PDF contains no usable native text.";
    addWarning({
      code: "NO_USABLE_TEXT",
      message: noUsableMessage,
    });
    status = "unusable";
  } else if (warnings.length > 0 || unresolvedVisuals.length > 0 || anySegmentHasExtractionLoss) {
    status = "partial";
  } else {
    status = "ready";
  }

  const candidate: SourceDocument = {
    id: documentId,
    fileName,
    format: "pdf",
    status,
    segments,
    warnings,
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence,
      visualAssets: [],
      auxiliaryContent: [],
      unresolvedVisuals,
    },
  };

  const validated = SourceDocumentSchema.safeParse(candidate);
  if (!validated.success) {
    const issueSummary = validated.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new ServiceError(
      "INVALID_OUTPUT",
      `Produced PDF SourceDocument failed schema validation: ${issueSummary}`,
      { cause: validated.error },
    );
  }

  const renderPages = [...renderPagesByNumber.values()].sort((a, b) => a.pageNumber - b.pageNumber);

  return {
    document: validated.data,
    renderPages,
    renderTargets,
  };
}

/**
 * Safely appends bounded visual-rendering limitations onto matching unresolved visual records
 * while preserving exact segments, segment evidence, warnings, and extraction status.
 */
export function appendUnresolvedVisualLimitations(
  document: SourceDocument,
  { limitationsByUnresolvedId, skipped }: RenderPlannedPdfVisualsOutput,
): SourceDocument {
  if (!document.ingestion || (!limitationsByUnresolvedId.size && !skipped.size)) {
    return document;
  }

  const updatedUnresolved = document.ingestion.unresolvedVisuals.map(
    (visual): UnresolvedSourceVisual => {
      const extra = limitationsByUnresolvedId.get(visual.id);
      const updated = extra
        ? { ...visual, limitations: deduplicateStrings([...(visual.limitations ?? []), ...extra]) }
        : visual;
      switch (skipped.get(visual.id)) {
        case "blank":
          return {
            ...updated,
            reasonCode: "OTHER_LIMITATION",
            explanation: NO_READING_NEEDED_PREFIX + " The image is blank.",
          };
        case "limit":
          return {
            ...updated,
            reasonCode: "PROCESSING_LIMIT_EXCEEDED",
            explanation: "This image exceeded the upload's processing limits.",
          };
        case "render":
          return {
            ...updated,
            reasonCode: "UNREADABLE_SOURCE",
            explanation: "This image could not be rendered.",
          };
        default:
          return updated;
      }
    },
  );

  return SourceDocumentSchema.parse({
    ...document,
    ingestion: {
      ...document.ingestion,
      unresolvedVisuals: updatedUnresolved,
    },
  });
}
