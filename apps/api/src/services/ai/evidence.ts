import { isDeepStrictEqual } from "node:util";
import {
  SourceReferenceListSchema,
  type SourceDocument,
  type SourceReference,
} from "@paperforge/shared";
import type { createRepositories } from "../../infrastructure/database/repositories.js";
import { DEFAULT_EVIDENCE_CHARACTERS } from "../../config/env.js";
import {
  interleavePassages,
  packPassages,
  scopedPassages,
  type Candidate,
  type EvidencePassage,
  type PackOptions,
} from "./passage-packing.js";
import { topicWords } from "../documents/understanding/builder.js";
import { ServiceError } from "../errors.js";
import { textExcerpt } from "./operation.js";
import {
  resolveSourceContext,
  type ResolvedSourceEntry,
  type SourceContext,
} from "../source-context.js";

type Sources = ReturnType<typeof createRepositories>["sources"];
export type InstructionalSourceReader = Pick<Sources, "get"> &
  Partial<Pick<Sources, "rankPassages">>;

export class UnusableSelection extends ServiceError {
  constructor(name: string) {
    super("SOURCE_UNUSABLE", "Choose a different part of " + name + " or upload a clearer copy.");
  }
}

interface IssuedContextRecord {
  readonly context: SourceContext;
  readonly originalSelection: readonly SourceReference[];
  readonly candidates: Candidate[][];
  readonly gaps: string[];
  readonly rank?: Sources["rankPassages"];
  readonly packed?: boolean;
  /** The complete selection that packed evidence was sampled from. */
  readonly full?: SourceContext;
  readonly budget?: number;
}

// Only the persisted resolver and its narrowing projection can issue evidence.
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
  record: Omit<IssuedContextRecord, "context">,
): SourceContext {
  issuedContexts.set(context, { ...record, context: structuredClone(context) });
  return context;
}

function requireIssued(context: SourceContext) {
  const trusted = issuedContexts.get(context);
  if (!trusted || !isDeepStrictEqual(trusted.context, context)) {
    throw new ServiceError(
      "INVALID_INPUT",
      "Use an intact instructional context issued from persisted sources.",
    );
  }
  return trusted;
}

export function requireGapConfirmation(context: SourceContext, accepted: boolean) {
  const { gaps } = requireIssued(context);
  if (!accepted && gaps.length)
    throw new ServiceError(
      "SOURCE_UNUSABLE",
      "Some source material needs checking: " +
        gaps.join(", ") +
        ". Confirm use of the available material or choose other parts.",
    );
}

/**
 * Reads the unforgeable canonical original instructional selection from an intact resolver-issued
 * (or projected) `SourceContext`. Rejects caller-constructed, cloned, or mutated contexts.
 */
export function getAuthoritativeOriginalSelection(context: SourceContext): SourceReference[] {
  return structuredClone(requireIssued(context).originalSelection) as SourceReference[];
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
  const empty = documents.find((d) => d.status === "unusable");
  if (empty) throw new UnusableSelection(empty.fileName);
  const resolved = resolveSourceContext(selection.data, documents);
  if (!resolved.ok) {
    throw new ServiceError("SOURCE_UNUSABLE", "The instructional selection could not be resolved.");
  }
  const gaps: string[] = [];
  const byId = new Map(documents.map((document) => [document.id, document]));
  const candidates = resolved.context.sources.map((source, i) => {
    const document = byId.get(source.document.id)!;
    const scope = scopedPassages(document, source, i + 1);
    if (!scope.candidates.length) throw new UnusableSelection(document.fileName);
    if (scope.gaps.length) gaps.push(document.fileName + " (" + scope.gaps.join(", ") + ")");
    return scope.candidates;
  });
  return issueContext(
    { ...resolved.context, hasPartialSources: gaps.length > 0 },
    {
      originalSelection: canonicalizeInstructionalSelection(resolved.context.requestedReferences),
      candidates,
      gaps,
      rank: sources.rankPassages?.bind(sources),
    },
  );
}

function requireInstructionalSelection(
  references: readonly SourceReference[],
  original: readonly SourceReference[],
): void {
  const requested = new Set(original.map(referenceKey));
  if (
    requested.size !== references.length ||
    !references.every((ref) => requested.delete(referenceKey(ref)))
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

export function evidencePassages(
  context: SourceContext,
  preserveIndentation = false,
): EvidencePassage[] {
  const record = requireIssued(context);
  if (!record.packed) throw new ServiceError("INVALID_INPUT", "Prepare evidence before using it.");
  // Only restore outer whitespace on complete issued parts. Never expand a
  // truncated passage, reintroduce filtered text, or change the stored index.
  const originals = new Map<string, string>();
  if (preserveIndentation)
    for (const { document, selectedSegments } of (record.full ?? context).sources)
      for (const segment of selectedSegments)
        originals.set(document.id + ":" + segment.id, segment.text.replace(/\r\n?/g, "\n"));
  return structuredClone(
    record.candidates
      .flat()
      .map(
        ({
          ordinal,
          source,
          sectionIndex,
          section,
          location,
          origin,
          text,
          references,
          parts,
        }) => ({
          ordinal,
          source,
          sectionIndex,
          section,
          location,
          origin,
          text: preserveIndentation
            ? parts
                .map((part) => {
                  const original = originals.get(references[0]!.documentId + ":" + part.id);
                  return original?.trim() === part.text ? original : part.text;
                })
                .join("\n")
            : text,
          references,
        }),
      ),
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

export function rewriteEvidence(
  sources: InstructionalSourceReader,
  defaults: readonly SourceReference[],
  selectedSourceIds?: readonly string[],
  query = "",
  budget = DEFAULT_EVIDENCE_CHARACTERS,
): string[] | undefined {
  const requested = selectedSourceIds?.map((documentId) => ({ documentId })) ?? defaults;
  const available = new Set<string>();
  for (const id of new Set(requested.map((r) => r.documentId.toLowerCase()))) {
    const source = sources.get(id);
    if (!source && selectedSourceIds) return;
    if (source && source.document.status !== "unusable") available.add(id);
  }
  const selection = uniqueEvidenceReferences(
    requested.filter((ref) => available.has(ref.documentId.toLowerCase())),
  );
  if (!selection.length) return [];
  try {
    const context = prepareEvidence(resolveInstructionalContext(selection, sources), {
      query,
      focus: false,
      budget,
    });
    return evidencePassages(context).map(
      (p) => (p.origin === "native" ? "" : "[AI-read] ") + p.text,
    );
  } catch (error) {
    if (error instanceof UnusableSelection) return [];
    throw error;
  }
}

export function preparePilotEvidence(
  context: SourceContext,
  options: { structuralReferences?: readonly SourceReference[] } = {},
) {
  // Reserve space for the bounded blueprint, schema and instructions under the 32 KiB limit.
  return prepareEvidence(context, { ...options, maxWireBytes: 21 * 1024 });
}

export interface MaterialBlock {
  source: number;
  title: string;
  location?: EvidencePassage["location"];
  characters: number;
  opening: string;
  /** Passage ordinals, both included. */
  from: number;
  to: number;
}

/**
 * Describes the complete selection behind packed evidence as adjacent blocks of similar size.
 * Sources that a topic focus ruled out stay out.
 */
export function materialBlocks(context: SourceContext, limit = 60) {
  const packed = requireIssued(context);
  const { candidates } = requireIssued(packed.full ?? context);
  const used = new Set(packed.candidates.flat().map((p) => p.source));
  const passages = candidates.flat().filter((p) => used.has(p.source));
  const characters = passages.reduce((sum, p) => sum + p.text.length, 0);
  const sampled = packed.candidates.flat().reduce((sum, p) => sum + p.text.length, 0);
  const groups: EvidencePassage[][] = [];
  const target = characters / limit;
  let size = 0;
  for (const passage of passages) {
    const last = groups.at(-1)?.at(-1);
    const joins =
      last?.source === passage.source &&
      size < (last.sectionIndex === passage.sectionIndex ? 2 * target : target);
    if (!joins) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(passage);
    size += passage.text.length;
  }
  const opening = Math.min(
    300,
    Math.floor((packed.budget ?? DEFAULT_EVIDENCE_CHARACTERS) / groups.length),
  );
  const blocks = groups.map((group): MaterialBlock => {
    const first = group[0]!;
    const last = group.at(-1)!;
    return {
      source: first.source,
      title: [...new Set(group.map((p) => p.section))].join(", ").slice(0, 200),
      location: first.location && {
        ...first.location,
        to: last.location?.to ?? first.location.to,
      },
      characters: group.reduce((sum, p) => sum + p.text.length, 0),
      opening: textExcerpt(first.text, opening),
      from: first.ordinal,
      to: last.ordinal,
    };
  });
  return { blocks, characters, complete: sampled >= characters };
}

/** Packs only the passages of the given blocks, with the whole evidence budget for them. */
export function blockEvidence(context: SourceContext, blocks: readonly MaterialBlock[]) {
  const { full, budget } = requireIssued(context);
  return prepareEvidence(full ?? context, {
    budget,
    within: (p) =>
      blocks.some((b) => b.source === p.source && b.from <= p.ordinal && p.ordinal <= b.to),
  });
}

/** The complete authorized selection that packed evidence was sampled from. */
export function completeSelection(context: SourceContext): SourceContext {
  return requireIssued(context).full ?? context;
}

function rankedPassages(trusted: IssuedContextRecord, query: string) {
  const ids = trusted.context.sources.map((s) => s.document.id);
  const scoped = trusted.context.sources.some((s) => s.selectionScope !== "document")
    ? trusted.candidates.flatMap((group, i) =>
        group.map(({ ordinal, text }) => ({ sourceId: ids[i]!, ordinal, text })),
      )
    : undefined;
  return trusted.rank?.(ids, query, scoped) ?? [];
}

/** Find evidence for an added slide before the cited rows narrow the batch. */
export function findSlidePassages(context: SourceContext, query: string): EvidencePassage[] {
  const trusted = requireIssued(context);
  const candidates = trusted.candidates.flat();
  const [hit] = rankedPassages(trusted, query);
  const match =
    hit &&
    candidates.find(
      (p) => p.references[0]!.documentId === hit.sourceId && p.ordinal === hit.ordinal,
    );
  if (match) return [structuredClone(match)];
  // Readers without a search index can still match the admitted text.
  const words = new Set(topicWords(query));
  let best: EvidencePassage | undefined;
  let score = 0;
  for (const passage of candidates) {
    const matches = topicWords(passage.text).filter((word) => words.has(word)).length;
    if (matches > score) {
      best = passage;
      score = matches;
    }
  }
  // For a generic heading with no hits, offer a sample across the selection.
  return structuredClone(best ? [best] : interleavePassages(candidates).slice(0, 4));
}

export function prepareEvidence(
  context: SourceContext,
  options: PackOptions & {
    readonly selection?: readonly SourceReference[];
    readonly structuralReferences?: readonly SourceReference[];
    readonly within?: (passage: EvidencePassage) => boolean;
  } = {},
): SourceContext {
  const trusted = requireIssued(context);
  if (options.selection !== undefined) {
    requireInstructionalSelection(options.selection, trusted.originalSelection);
  }
  if (options.structuralReferences !== undefined) {
    requireNonStructuralSources(
      new Set(trusted.originalSelection.map((ref) => ref.documentId.toLowerCase())),
      options.structuralReferences,
    );
  }
  if (trusted.packed && !options.maxWireBytes) return context;
  const scores = new Map<string, Map<number, number>>();
  if (options.query && trusted.rank) {
    for (const { sourceId, ordinal, score } of rankedPassages(trusted, options.query)) {
      const id = sourceId.toLowerCase();
      const ranks = scores.get(id) ?? new Map();
      ranks.set(ordinal, score);
      scores.set(id, ranks);
    }
  }
  const budget = options.budget ?? DEFAULT_EVIDENCE_CHARACTERS;
  const { within } = options;
  const entries = trusted.context.sources
    .map((source, i) => {
      const all = trusted.candidates[i]!;
      return { source, all, offered: within ? all.filter(within) : all };
    })
    .filter((entry) => entry.offered.length);
  const groups = packPassages(
    entries.map((entry) => entry.offered),
    scores,
    budget,
    options,
  );
  const sources: ResolvedSourceEntry[] = [];
  const requestedReferences: SourceReference[] = [];
  const candidates: Candidate[][] = [];
  for (const [index, group] of groups.entries()) {
    if (!group.length) continue;
    const { source, all } = entries[index]!;
    const documentId = source.document.id;
    const texts = new Map<string, string>();
    for (const passage of group) {
      for (const { id, text } of passage.parts)
        texts.set(id, texts.has(id) ? texts.get(id) + "\n" + text : text);
    }
    const selectedSegments = source.selectedSegments.flatMap((segment) => {
      const text = texts.get(segment.id);
      return text === undefined ? [] : [{ ...structuredClone(segment), text }];
    });
    const complete =
      source.selectionScope === "document" &&
      group.length === all.length &&
      group.every((p, i) => p.text === all[i]!.text) &&
      selectedSegments.length === source.selectedSegments.length;
    if (complete) requestedReferences.push({ documentId });
    else
      for (const segment of selectedSegments)
        requestedReferences.push({ documentId, segmentId: segment.id });
    sources.push({
      document: { ...source.document },
      selectedSegments,
      selectionScope: complete ? "document" : "segments",
      warnings: [],
    });
    candidates.push(group);
  }
  if (!sources.length) throw new UnusableSelection(trusted.context.sources[0]!.document.fileName);
  return issueContext(
    { requestedReferences, sources, hasPartialSources: trusted.context.hasPartialSources },
    {
      candidates,
      originalSelection: trusted.originalSelection,
      gaps: trusted.gaps,
      packed: true,
      full: trusted.full ?? context,
      budget,
    },
  );
}
