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

interface IssuedContextRecord {
  readonly context: SourceContext;
  /**
   * Canonical authoritative original instructional selection attested by `resolveInstructionalContext`
   * (lowercase UUIDs, first-occurrence deduplicated, preserving exact order, whole-document vs
   * segment-level scope, and any excluded references before native-text projection).
   */
  readonly originalSelection: readonly SourceReference[];
}

// Only the persisted resolver and this module's native-text projection can issue evidence.
// The private copy never shares nested data with the issued object or an adapter.
const issuedContexts = new WeakMap<SourceContext, IssuedContextRecord>();

function normalizeCanonicalReference(reference: SourceReference): SourceReference {
  return reference.segmentId !== undefined
    ? {
        documentId: reference.documentId.toLowerCase(),
        segmentId: reference.segmentId.toLowerCase(),
      }
    : {
        documentId: reference.documentId.toLowerCase(),
      };
}

/**
 * Canonicalizes a nonempty `SourceReference` list using PaperForge's canonical
 * `SourceReferenceListSchema` semantics:
 * - Rejects duplicate `(documentId, segmentId ?? "")` references case-insensitively.
 * - Normalizes UUIDs case-insensitively to lowercase.
 * - Preserves exact order across distinct references (order-sensitive).
 * - Keeps whole-document `{ documentId }` strictly distinct from segment-level `{ documentId, segmentId }`.
 */
export function canonicalizeInstructionalSelection(
  references: readonly SourceReference[],
): SourceReference[] {
  const parsed = SourceReferenceListSchema.safeParse(references);
  if (!parsed.success || parsed.data.length === 0) {
    throw new ServiceError("INVALID_INPUT", "Supply a nonempty, valid instructional selection.");
  }
  return parsed.data.map(normalizeCanonicalReference);
}

function issueContext(
  context: SourceContext,
  originalSelection: readonly SourceReference[],
): SourceContext {
  issuedContexts.set(context, {
    context: structuredClone(context),
    originalSelection: structuredClone(originalSelection),
  });
  return context;
}

/**
 * Reads the unforgeable canonical original instructional selection from an intact resolver-issued
 * (or projected) `SourceContext`. Rejects caller-constructed, cloned, or mutated contexts.
 */
export function getAuthoritativeOriginalSelection(context: SourceContext): SourceReference[] {
  const trusted = issuedContexts.get(context);
  if (trusted === undefined || !isDeepStrictEqual(trusted.context, context)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Use an intact instructional context issued from persisted sources.",
    );
  }
  return structuredClone(trusted.originalSelection) as SourceReference[];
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
  return issueContext(
    resolved.context,
    canonicalizeInstructionalSelection(resolved.context.requestedReferences),
  );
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

function nativeTextIds(context: ResolvedSourceEntry["structuredContext"]) {
  return (
    context &&
    new Set(
      context.segmentEvidence
        .filter((evidence) => evidence.kind === "text" && evidence.origin === "native")
        .map((evidence) => evidence.segmentId.toLowerCase()),
    )
  );
}

/** Rewrites can use partial excerpts. A missing explicit selection is distinct from no usable text. */
export function rewriteEvidence(
  sources: InstructionalSourceReader,
  defaults: readonly SourceReference[],
  selectedSourceIds?: readonly string[],
): string[] | undefined {
  const selection: readonly SourceReference[] =
    selectedSourceIds?.map((documentId) => ({ documentId })) ?? defaults;
  const scopes = new Map<string, Set<string>>();
  for (const ref of selection) {
    const id = ref.documentId.toLowerCase();
    const scope = scopes.get(id) ?? new Set<string>();
    scope.add(ref.segmentId?.toLowerCase() ?? "");
    scopes.set(id, scope);
  }
  const excerpts: string[] = [];
  let remaining = MAX_GENERATION_TEXT_LENGTH;
  for (const [id, scope] of scopes) {
    if (!selectedSourceIds && (!remaining || excerpts.length >= MAX_GENERATION_TEXT_SEGMENTS))
      break;
    const doc = sources.get(id)?.document;
    if (!doc && selectedSourceIds) return undefined;
    if (!doc || (doc.status !== "ready" && doc.status !== "partial")) continue;
    const native = nativeTextIds(doc.ingestion);
    for (const segment of doc.segments) {
      if (!remaining || excerpts.length >= MAX_GENERATION_TEXT_SEGMENTS) break;
      const key = segment.id.toLowerCase();
      if ((!scope.has("") && !scope.has(key)) || (native && !native.has(key))) continue;
      const text = segment.text
        .trim()
        .slice(0, remaining)
        .replace(/[\uD800-\uDBFF]$/, "");
      if (text) {
        excerpts.push(text);
        remaining -= text.length;
      }
    }
  }
  return excerpts;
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
  if (trusted === undefined || !isDeepStrictEqual(trusted.context, context)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Use an intact instructional context issued from persisted sources.",
    );
  }
  if (options.selection !== undefined) {
    requireInstructionalSelection(options.selection, trusted.context);
  }
  if (options.structuralReferences !== undefined) {
    requireNonStructuralSources(
      new Set(trusted.context.sources.map((source) => source.document.id.toLowerCase())),
      options.structuralReferences,
    );
  }
  const sources: ResolvedSourceEntry[] = [];
  const requestedReferences: SourceReference[] = [];
  let textLength = 0;
  let segmentCount = 0;

  for (const source of trusted.context.sources) {
    const native = nativeTextIds(source.structuredContext);
    const selectedSegments = source.selectedSegments.filter(
      (segment) => native === undefined || native.has(segment.id.toLowerCase()),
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

  // Propagate the resolver-attested original selection through native-text projection so
  // downstream authorization boundaries enforce the exact original selection without leaking
  // excluded references or metadata into the projected external provider context.
  return issueContext(
    {
      requestedReferences,
      sources,
      hasPartialSources: sources.some((source) => source.document.status === "partial"),
    },
    trusted.originalSelection,
  );
}
