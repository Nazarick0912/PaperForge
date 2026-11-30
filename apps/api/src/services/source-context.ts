import {
  SourceDocumentSchema,
  SourceReferenceSchema,
  sourceReferenceResolves,
  type ExtractionStatus,
  type ExtractionWarning,
  type SourceDocument,
  type SourceLocator,
  type SourceReference,
  type SourceSegment,
} from "@paperforge/shared";

export type UsableExtractionStatus = Extract<ExtractionStatus, "ready" | "partial">;

export type ResolvedSourceDocumentMetadata = Omit<
  Pick<SourceDocument, "id" | "fileName" | "format" | "status">,
  "status"
> & {
  readonly status: UsableExtractionStatus;
};

export interface ResolvedSourceEntry {
  readonly document: ResolvedSourceDocumentMetadata;
  readonly selectedSegments: readonly SourceSegment[];
  readonly selectionScope: "document" | "segments";
  readonly warnings: readonly ExtractionWarning[];
}

export interface SourceContext {
  readonly requestedReferences: readonly SourceReference[];
  readonly sources: readonly ResolvedSourceEntry[];
  readonly hasPartialSources: boolean;
}

export type SourceContextIssueCode =
  | "EMPTY_REFERENCES"
  | "INVALID_REFERENCE"
  | "INVALID_DOCUMENT"
  | "DUPLICATE_DOCUMENT_ID"
  | "MISSING_SOURCE_DOCUMENT"
  | "UNUSABLE_SOURCE_DOCUMENT"
  | "MISSING_SOURCE_SEGMENT";

export interface SourceContextIssue {
  readonly code: SourceContextIssueCode;
  readonly path: string;
  readonly message: string;
}

export type SourceContextResolutionResult =
  | {
      readonly ok: true;
      readonly context: SourceContext;
    }
  | {
      readonly ok: false;
      readonly issues: readonly SourceContextIssue[];
    };

type UsableSourceDocument = SourceDocument & { readonly status: UsableExtractionStatus };

function normalizeUuid(id: string): string {
  return id.toLowerCase();
}

function formatIndexedIssuePath(
  rootName: string,
  index: number,
  subPath: readonly PropertyKey[],
): string {
  let result = `${rootName}[${index}]`;
  for (const segment of subPath) {
    if (typeof segment === "number") {
      result += `[${segment}]`;
    } else {
      result += `.${String(segment)}`;
    }
  }
  return result;
}

function cloneLocator(locator: SourceLocator): SourceLocator {
  switch (locator.kind) {
    case "pdf-page":
      return { kind: "pdf-page", pageNumber: locator.pageNumber };
    case "pptx-slide":
      return { kind: "pptx-slide", slideNumber: locator.slideNumber };
    case "docx-paragraph":
      return { kind: "docx-paragraph", paragraphNumber: locator.paragraphNumber };
  }
}

function cloneSegment(segment: SourceSegment): SourceSegment {
  if (segment.locator !== undefined) {
    return {
      id: segment.id,
      text: segment.text,
      locator: cloneLocator(segment.locator),
    };
  }
  if (Object.hasOwn(segment, "locator")) {
    return {
      id: segment.id,
      text: segment.text,
      locator: undefined,
    };
  }
  return {
    id: segment.id,
    text: segment.text,
  };
}

function cloneWarning(warning: ExtractionWarning): ExtractionWarning {
  if (warning.locator !== undefined) {
    return {
      code: warning.code,
      message: warning.message,
      locator: cloneLocator(warning.locator),
    };
  }
  if (Object.hasOwn(warning, "locator")) {
    return {
      code: warning.code,
      message: warning.message,
      locator: undefined,
    };
  }
  return {
    code: warning.code,
    message: warning.message,
  };
}

function projectDocumentMetadata(document: UsableSourceDocument): ResolvedSourceDocumentMetadata {
  return {
    id: document.id,
    fileName: document.fileName,
    format: document.format,
    status: document.status,
  };
}

/**
 * Pure, deterministic resolver converting requested `SourceReference`s and supplied
 * `SourceDocument` snapshots into a metadata-only + permitted-segment `SourceContext`.
 *
 * Validation order:
 * 1. Top-level array shapes and non-empty requested references.
 * 2. Individual `SourceReferenceSchema` validation.
 * 3. Complete `SourceDocumentSchema` validation across all supplied snapshots.
 * 4. Case-insensitive duplicate supplied document identity detection.
 * 5. Individual reference resolution (`MISSING_SOURCE_DOCUMENT` -> `UNUSABLE_SOURCE_DOCUMENT`
 *    -> `MISSING_SOURCE_SEGMENT`) prior to consolidation.
 * 6. First-occurrence deduplication and canonical segment projection.
 */
export function resolveSourceContext(
  requestedReferences: readonly SourceReference[],
  availableDocuments: readonly SourceDocument[],
): SourceContextResolutionResult {
  const issues: SourceContextIssue[] = [];
  const referencesIsArray = Array.isArray(requestedReferences);
  const documentsIsArray = Array.isArray(availableDocuments);

  if (!referencesIsArray) {
    issues.push({
      code: "INVALID_REFERENCE",
      path: "requestedReferences",
      message: "requestedReferences must be an array",
    });
  } else if (requestedReferences.length === 0) {
    issues.push({
      code: "EMPTY_REFERENCES",
      path: "requestedReferences",
      message: "At least one source reference is required to resolve source context",
    });
  }

  if (!documentsIsArray) {
    issues.push({
      code: "INVALID_DOCUMENT",
      path: "availableDocuments",
      message: "availableDocuments must be an array",
    });
  }

  const validReferences: Array<{ index: number; reference: SourceReference }> = [];
  if (referencesIsArray) {
    for (let index = 0; index < requestedReferences.length; index += 1) {
      const parsed = SourceReferenceSchema.safeParse(requestedReferences[index]);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          issues.push({
            code: "INVALID_REFERENCE",
            path: formatIndexedIssuePath("requestedReferences", index, issue.path),
            message: issue.message,
          });
        }
      } else {
        validReferences.push({ index, reference: parsed.data });
      }
    }
  }

  const validDocuments: Array<{ index: number; document: SourceDocument }> = [];
  if (documentsIsArray) {
    for (let index = 0; index < availableDocuments.length; index += 1) {
      const parsed = SourceDocumentSchema.safeParse(availableDocuments[index]);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          issues.push({
            code: "INVALID_DOCUMENT",
            path: formatIndexedIssuePath("availableDocuments", index, issue.path),
            message: issue.message,
          });
        }
      } else {
        validDocuments.push({ index, document: parsed.data });
      }
    }
  }

  const documentsByKey = new Map<string, SourceDocument>();
  for (const { index, document } of validDocuments) {
    const docKey = normalizeUuid(document.id);
    if (documentsByKey.has(docKey)) {
      issues.push({
        code: "DUPLICATE_DOCUMENT_ID",
        path: `availableDocuments[${index}].id`,
        message: `Duplicate supplied source document ID "${document.id}" is ambiguous`,
      });
    } else {
      documentsByKey.set(docKey, document);
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const resolvedSteps: Array<{
    docKey: string;
    document: UsableSourceDocument;
    segment?: SourceSegment;
  }> = [];

  for (const { index, reference } of validReferences) {
    const docKey = normalizeUuid(reference.documentId);
    const matchedDocument = documentsByKey.get(docKey);

    if (!matchedDocument) {
      issues.push({
        code: "MISSING_SOURCE_DOCUMENT",
        path: `requestedReferences[${index}].documentId`,
        message: `Source document "${reference.documentId}" was not found in availableDocuments`,
      });
      continue;
    }

    if (matchedDocument.status === "unusable") {
      issues.push({
        code: "UNUSABLE_SOURCE_DOCUMENT",
        path: `requestedReferences[${index}].documentId`,
        message: `Source document "${matchedDocument.id}" has status "unusable" and is not eligible as generation context`,
      });
      continue;
    }

    const usableDocument: UsableSourceDocument = matchedDocument as UsableSourceDocument;

    if (reference.segmentId !== undefined) {
      if (!sourceReferenceResolves(reference, usableDocument)) {
        issues.push({
          code: "MISSING_SOURCE_SEGMENT",
          path: `requestedReferences[${index}].segmentId`,
          message: `Source segment "${reference.segmentId}" was not found in source document "${usableDocument.id}"`,
        });
        continue;
      }

      const targetSegmentKey = normalizeUuid(reference.segmentId);
      const matchedSegment = usableDocument.segments.find(
        (segment) => normalizeUuid(segment.id) === targetSegmentKey,
      );

      if (!matchedSegment) {
        issues.push({
          code: "MISSING_SOURCE_SEGMENT",
          path: `requestedReferences[${index}].segmentId`,
          message: `Source segment "${reference.segmentId}" was not found in source document "${usableDocument.id}"`,
        });
        continue;
      }

      resolvedSteps.push({
        docKey,
        document: usableDocument,
        segment: matchedSegment,
      });
    } else {
      resolvedSteps.push({
        docKey,
        document: usableDocument,
      });
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  const seenReferenceKeys = new Set<string>();
  const canonicalRequestedReferences: SourceReference[] = [];
  const selectionByDocKey = new Map<
    string,
    {
      document: UsableSourceDocument;
      hasDocumentScope: boolean;
      selectedSegmentKeys: Set<string>;
    }
  >();

  for (const step of resolvedSteps) {
    const segmentKey = step.segment !== undefined ? normalizeUuid(step.segment.id) : "";
    const referenceKey = `${step.docKey}::${segmentKey}`;

    if (!seenReferenceKeys.has(referenceKey)) {
      seenReferenceKeys.add(referenceKey);
      if (step.segment !== undefined) {
        canonicalRequestedReferences.push({
          documentId: step.document.id,
          segmentId: step.segment.id,
        });
      } else {
        canonicalRequestedReferences.push({
          documentId: step.document.id,
        });
      }
    }

    let accumulator = selectionByDocKey.get(step.docKey);
    if (!accumulator) {
      accumulator = {
        document: step.document,
        hasDocumentScope: false,
        selectedSegmentKeys: new Set<string>(),
      };
      selectionByDocKey.set(step.docKey, accumulator);
    }

    if (step.segment === undefined) {
      accumulator.hasDocumentScope = true;
    } else {
      accumulator.selectedSegmentKeys.add(segmentKey);
    }
  }

  const sources: ResolvedSourceEntry[] = [];
  let hasPartialSources = false;

  for (const accumulator of selectionByDocKey.values()) {
    const { document, hasDocumentScope, selectedSegmentKeys } = accumulator;
    const selectionScope: "document" | "segments" = hasDocumentScope ? "document" : "segments";
    const selectedSegments = (
      hasDocumentScope
        ? document.segments
        : document.segments.filter((segment) => selectedSegmentKeys.has(normalizeUuid(segment.id)))
    ).map(cloneSegment);
    const warnings = document.warnings.map(cloneWarning);

    if (document.status === "partial") {
      hasPartialSources = true;
    }

    sources.push({
      document: projectDocumentMetadata(document),
      selectedSegments,
      selectionScope,
      warnings,
    });
  }

  return {
    ok: true,
    context: {
      requestedReferences: canonicalRequestedReferences,
      sources,
      hasPartialSources,
    },
  };
}
