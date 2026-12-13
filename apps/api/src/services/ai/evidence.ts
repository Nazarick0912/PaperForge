import { isDeepStrictEqual } from "node:util";
import {
  SourceReferenceListSchema,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
import type { createRepositories } from "../../infrastructure/database/repositories.js";
import { ServiceError } from "../errors.js";
import {
  resolveSourceContext,
  type ResolvedSourceEntry,
  type SourceContext,
} from "../source-context.js";

export const MAX_GENERATION_TEXT_LENGTH = 24_000;
export const MAX_GENERATION_TEXT_SEGMENTS = 32;

export type InstructionalSourceReader = Pick<
  ReturnType<typeof createRepositories>["sources"],
  "get"
>;

// Only the persisted resolver and this module's native-text projection can issue evidence.
// The private copy never shares nested data with the issued object or an adapter.
const issuedContexts = new WeakMap<SourceContext, SourceContext>();

function issueContext(context: SourceContext): SourceContext {
  issuedContexts.set(context, structuredClone(context));
  return context;
}

function requireNonStructuralSources(
  documentIds: ReadonlySet<string>,
  structuralReferences: readonly SourceReference[],
): void {
  if (
    structuralReferences.some((reference) => documentIds.has(reference.documentId.toLowerCase()))
  ) {
    throw new ServiceError(
      "SOURCE_UNUSABLE",
      "Blueprint structural sources cannot ground this draft.",
    );
  }
}

function referenceKey(reference: SourceReference): string {
  return `${reference.documentId.toLowerCase()}:${reference.segmentId?.toLowerCase() ?? ""}`;
}

/** Load authoritative persisted snapshots. Operations project the returned context before dispatch. */
export function resolveInstructionalContext(
  references: readonly SourceReference[],
  sources: InstructionalSourceReader,
  structuralReferences: readonly SourceReference[] = [],
): SourceContext {
  const selection = SourceReferenceListSchema.safeParse(references);
  if (!selection.success || selection.data.length === 0) {
    throw new ServiceError("INVALID_INPUT", "Supply a nonempty, valid instructional selection.");
  }
  const ids = new Set(selection.data.map((reference) => reference.documentId.toLowerCase()));
  requireNonStructuralSources(ids, structuralReferences);
  let documents: SourceDocument[];
  try {
    documents = [...ids].flatMap((id) => {
      const saved = sources.get(id);
      return saved === undefined ? [] : [saved.document];
    });
  } catch (cause) {
    throw new ServiceError("INTERNAL_ERROR", "The instructional sources could not be loaded.", {
      cause,
    });
  }
  const resolved = resolveSourceContext(selection.data, documents);
  if (!resolved.ok) {
    throw new ServiceError("SOURCE_UNUSABLE", "The instructional selection could not be resolved.");
  }
  return issueContext(resolved.context);
}

function requireInstructionalSelection(
  references: readonly SourceReference[],
  context: SourceContext,
): void {
  const requested = new Set(context.requestedReferences.map(referenceKey));
  if (
    requested.size !== references.length ||
    !references.every((ref) => requested.has(referenceKey(ref)))
  ) {
    throw new ServiceError(
      "INVALID_INPUT",
      "The instructional context must match the configured selection.",
    );
  }
}

/** Capture admitted scope before calling an adapter, which may hold mutable copies. */
export function admittedReferenceValidator(
  context: SourceContext,
  code: "INVALID_INPUT" | "INVALID_OUTPUT" = "INVALID_OUTPUT",
) {
  const admitted = new Map(
    context.sources.map((source) => [
      source.document.id.toLowerCase(),
      {
        wholeDocument: source.selectionScope === "document",
        segments: new Set(source.selectedSegments.map((segment) => segment.id.toLowerCase())),
      },
    ]),
  );
  return (references: readonly SourceReference[], requireSegment = false): void => {
    for (const reference of references) {
      const source = admitted.get(reference.documentId.toLowerCase());
      const permitted =
        reference.segmentId === undefined
          ? source?.wholeDocument
          : source?.segments.has(reference.segmentId.toLowerCase());
      if (!permitted) {
        throw new ServiceError(code, "A reference cites evidence outside the admitted selection.");
      }
    }
    if (requireSegment && !references.some((reference) => reference.segmentId !== undefined)) {
      throw new ServiceError(code, "The generated item must cite a selected segment.");
    }
  };
}

export function nativeTextPassages(context: SourceContext) {
  return context.sources.flatMap((source) =>
    source.selectedSegments.map((segment) => ({
      text: segment.text,
      reference: { documentId: source.document.id, segmentId: segment.id },
    })),
  );
}

export function uniqueEvidenceReferences(
  references: readonly SourceReference[],
): SourceReference[] {
  const unique = new Map<string, SourceReference>();
  for (const reference of references) {
    const key = referenceKey(reference);
    if (!unique.has(key)) unique.set(key, reference);
  }
  return [...unique.values()];
}

/**
 * Prepare resolved context for the native-text capability. Bounds count whole segments
 * and UTF-16 code units of verbatim text. An over-limit selection is rejected in full.
 */
export function prepareNativeTextContext(
  context: SourceContext,
  options: {
    readonly selection?: readonly SourceReference[];
    readonly structuralReferences?: readonly SourceReference[];
  } = {},
): SourceContext {
  const trusted = issuedContexts.get(context);
  if (trusted === undefined || !isDeepStrictEqual(trusted, context)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Use an intact instructional context issued from persisted sources.",
    );
  }
  if (options.selection !== undefined) requireInstructionalSelection(options.selection, trusted);
  if (options.structuralReferences !== undefined) {
    requireNonStructuralSources(
      new Set(trusted.sources.map((source) => source.document.id.toLowerCase())),
      options.structuralReferences,
    );
  }
  const sources: ResolvedSourceEntry[] = [];
  const requestedReferences: SourceReference[] = [];
  let textLength = 0;
  let segmentCount = 0;

  for (const source of trusted.sources) {
    const nativeTextIds = source.structuredContext
      ? new Set(
          source.structuredContext.segmentEvidence
            .filter((evidence) => evidence.kind === "text" && evidence.origin === "native")
            .map((evidence) => evidence.segmentId.toLowerCase()),
        )
      : undefined;
    const selectedSegments = source.selectedSegments.filter(
      (segment) => nativeTextIds === undefined || nativeTextIds.has(segment.id.toLowerCase()),
    );
    if (selectedSegments.length === 0) {
      continue;
    }

    segmentCount += selectedSegments.length;
    for (const segment of selectedSegments) {
      textLength += segment.text.length;
    }
    if (segmentCount > MAX_GENERATION_TEXT_SEGMENTS || textLength > MAX_GENERATION_TEXT_LENGTH) {
      throw new ServiceError(
        "SOURCE_UNUSABLE",
        `Select at most ${MAX_GENERATION_TEXT_SEGMENTS} native text segments totaling at most ${MAX_GENERATION_TEXT_LENGTH} UTF-16 code units.`,
      );
    }

    const documentId = source.document.id;
    const coversWholeDocument =
      source.selectionScope === "document" &&
      selectedSegments.length === source.selectedSegments.length;
    if (coversWholeDocument) {
      requestedReferences.push({ documentId });
    } else {
      for (const segment of selectedSegments) {
        requestedReferences.push({ documentId, segmentId: segment.id });
      }
    }
    sources.push({
      document: { ...source.document },
      selectedSegments: structuredClone(selectedSegments),
      selectionScope: coversWholeDocument ? "document" : "segments",
      warnings: [],
    });
  }

  if (sources.length === 0) {
    throw new ServiceError("SOURCE_UNUSABLE", "Select at least one usable native text segment.");
  }

  return issueContext({
    requestedReferences,
    sources,
    hasPartialSources: sources.some((source) => source.document.status === "partial"),
  });
}
