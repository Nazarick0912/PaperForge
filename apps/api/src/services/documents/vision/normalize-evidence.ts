import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  MAX_SOURCE_TABLE_COLUMNS,
  MAX_SOURCE_TABLE_GRID_SLOTS,
  MAX_SOURCE_TABLE_ROWS,
  SOURCE_INGESTION_SCHEMA_VERSION,
  SourceAiExtractionProvenanceSchema,
  SourceChartObservationSchema,
  SourceDocumentSchema,
  SourceEquationLatexSchema,
  SourceEquationSchema,
  SourceFigureObservationSchema,
  SourceDetailedProvenanceSchema,
  SourceSegmentEvidenceSchema,
  SourceTableSchema,
  SourceVisualAssetSchema,
  projectSourceSegmentText,
  type ExtractionStatus,
  type ExtractionWarning,
  type ExtractionWarningCode,
  type SourceAiExtractionProvenance,
  type SourceAuxiliaryContent,
  type SourceChartAxis,
  type SourceChartDataPoint,
  type SourceChartObservation,
  type SourceChartType,
  type SourceDocument,
  type SourceDetailedProvenance,
  type SourceEquation,
  type SourceEvidenceExtractionLoss,
  type SourceEvidenceUncertainty,
  type SourceFigureComponent,
  type SourceFigureObservation,
  type SourceFigureRelationship,
  type SourceNormalizedBoundingBox,
  type SourcePdfProvenance,
  type SourceSegment,
  type SourceSegmentEvidence,
  type SourceTable,
  type SourceTableCell,
  type SourceVisualAsset,
  type UnresolvedSourceVisual,
  type UnresolvedSourceVisualReasonCode,
} from "@paperforge/shared";
import {
  SCAN_INCOMPLETE,
  HANDWRITING_OVERLAP,
  READING_ORDER,
  NO_READING_NEEDED_PREFIX,
  PARTIALLY_READ_PREFIX,
} from "../source-markers.js";
import { detectMaterialReadingOrderUncertainty } from "../pdf/text-assembly.js";
import type { WorkerPlannedPageGeometry } from "../pdf/types.js";
import { bodySegmentIds, readsAsPageFurniture } from "../understanding/builder.js";
import { excludeHandwriting, handwritingFilter } from "./handwriting.js";
import { COMPATIBLE_PROMPT_VERSION_V2, DECORATION_ONLY } from "./prompt-v2.js";
import { z } from "zod";
import { ServiceError } from "../../errors.js";
import {
  VisualExtractionPayloadV2Schema,
  type ChartObservationV2,
  type ExtractedTableV2,
  type MathematicalExpressionV2,
  type VisualExtractionPayloadV2,
} from "./response-v2.js";
import type { VisionExtractionProvenance } from "./types.js";

const UuidV4Schema = z.uuidv4();
const BOX_MATCH_EPSILON = 1e-4;

export type VisualNormalizationErrorCode =
  | "MOCK_EVIDENCE_PROHIBITED"
  | "IDENTITY_MISMATCH"
  | "ASSET_MISMATCH"
  | "PROVENANCE_MISMATCH"
  | "DUPLICATE_TARGET_RESULT"
  | "INVALID_NATIVE_DOCUMENT"
  | "INVALID_OBSERVATION_PAYLOAD"
  | "CANONICAL_DOCUMENT_INVALID";

export class VisualNormalizationError extends ServiceError {
  public readonly normalizationCode: VisualNormalizationErrorCode;

  constructor(
    normalizationCode: VisualNormalizationErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super("INVALID_OUTPUT", message, options);
    this.name = "VisualNormalizationError";
    this.normalizationCode = normalizationCode;
  }
}

export interface VerifiedVisualTargetDescriptor {
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly unresolvedVisualId: string;
  readonly regionId: string;
  readonly visualAsset: SourceVisualAsset;
  readonly expectedProvenance: SourceDetailedProvenance;
}

export interface UnresolvedVisualTargetDescriptor {
  readonly jobId: string;
  readonly prospectiveSourceId: string;
  readonly unresolvedVisualId: string;
  readonly regionId?: string;
  readonly visualAsset?: SourceVisualAsset;
  readonly expectedProvenance: SourceDetailedProvenance;
}

export type HybridVisualTargetResult =
  | {
      readonly kind: "observation";
      readonly target: VerifiedVisualTargetDescriptor;
      readonly observation: VisualExtractionPayloadV2;
      readonly provenance: VisionExtractionProvenance;
      /** Educational extraction/observation warnings only (never usage/billing/accounting warnings). */
      readonly extractionWarnings?: readonly string[];
    }
  | {
      readonly kind: "unresolved";
      readonly target: UnresolvedVisualTargetDescriptor;
      readonly reasonCode: UnresolvedSourceVisualReasonCode;
      readonly explanation: string;
      readonly limitations?: readonly string[];
    };

export interface NormalizeHybridPdfDocumentInput {
  /** Native-only SourceDocument with verified visualAssets attached (from B1 validator). */
  readonly nativeDocument: SourceDocument;
  readonly pdfPages?: readonly Pick<WorkerPlannedPageGeometry, "pageNumber" | "textLayer">[];
  /** Ingestion job identity for strict cross-validation against visual provenance. */
  readonly jobId: string;
  /** Processed/skipped/failed visual target outcomes to merge into the canonical document. */
  readonly targetResults: readonly HybridVisualTargetResult[];
}

export interface NormalizedHybridPdfDocumentResult {
  readonly document: SourceDocument;
  readonly resolvedUnresolvedIds: readonly string[];
  readonly retainedUnresolvedIds: readonly string[];
  readonly emittedAiSegmentIds: readonly string[];
  readonly suppressedDuplicateTextCount: number;
}

function normalizeUuid(id: string): string {
  return id.toLowerCase();
}

function mintDisjointUuid(usedIds: Set<string>): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = randomUUID();
    const key = normalizeUuid(candidate);
    if (!usedIds.has(key)) {
      usedIds.add(key);
      return candidate;
    }
  }
  throw new ServiceError("INTERNAL_ERROR", "Unable to generate a disjoint UUID v4 identity.");
}

function deduplicateNonEmptyStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeForComparison(text: string): string {
  return text.trim().replace(/\s+/gu, " ");
}

function normalizeIgnoringPunctuation(text: string): string {
  return (
    text
      .normalize("NFKC")
      .replace(/['\u2018\u2019]/gu, "")
      // Join thousands groups (1,000 = 1000) but keep decimals and lists (1.5, 1,2,3) apart.
      .replace(/(?<=\p{N})[,.](?=\p{N}{3}(?!\p{N}))/gu, "")
      .replace(/\p{P}+/gu, " ")
      .trim()
      .replace(/\s+/gu, " ")
  );
}

function firstWord(text: string): string {
  const space = text.indexOf(" ");
  return space === -1 ? text : text.slice(0, space);
}

type LineAt = (offset: number) => string | undefined;

/**
 * Counts how many consecutive lines from each start hold the exact same word sequence.
 * A printed paragraph arrives line by line while an image reading returns it whole;
 * a table row can arrive the other way round.
 */
function matchingRun(
  a: LineAt,
  b: LineAt,
  budget?: { steps: number },
): readonly [number, number] | undefined {
  let i = 0;
  let j = 0;
  let left = a(i++);
  let right = b(j++);
  let leftAt = 0;
  let rightAt = 0;
  while (left && right) {
    if (budget && budget.steps-- <= 0) return undefined;
    const leftRest = left.length - leftAt;
    const rightRest = right.length - rightAt;
    const shared = Math.min(leftRest, rightRest);
    if (!left.startsWith(right.slice(rightAt, rightAt + shared), leftAt)) return undefined;
    if (leftRest === rightRest) return [i, j];
    if (leftRest < rightRest) {
      if (right[rightAt + shared] !== " ") return undefined;
      rightAt += shared + 1;
      left = a(i++);
      leftAt = 0;
    } else {
      if (left[leftAt + shared] !== " ") return undefined;
      leftAt += shared + 1;
      right = b(j++);
      rightAt = 0;
    }
  }
  return undefined;
}

function overlaps(a?: SourceNormalizedBoundingBox, b?: SourceNormalizedBoundingBox) {
  return !a || !b || (a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0);
}

/** Whether a line sits directly below another in the same column, as wrapped text does. */
function continues(a?: SourceNormalizedBoundingBox, b?: SourceNormalizedBoundingBox): boolean {
  if (!a || !b) return true;
  const heightA = a.y1 - a.y0;
  const heightB = b.y1 - b.y0;
  // Neighbouring columns can graze each other, so require a real share of the narrower line.
  const shared = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  return (
    shared > 0 &&
    shared >= 0.25 * Math.min(a.x1 - a.x0, b.x1 - b.x0) &&
    b.y0 >= a.y0 + 0.25 * heightA &&
    b.y0 - a.y1 <= 2 * Math.max(heightA, heightB)
  );
}

interface AlignableNativeLine {
  readonly id: number;
  readonly text: string;
  readonly bounds?: SourceNormalizedBoundingBox;
}

interface AlignedBlock {
  readonly nativeStart: number;
  readonly nativeLen: number;
  readonly readingStart: number;
  readonly readingLen: number;
  readonly words: number;
}

// Real pages stay well below these. They bound pages that repeat one line hundreds of times.
const MAX_ALIGNMENT_CANDIDATES = 2_500;
const MAX_ALIGNMENT_STEPS = 50_000;
const MAX_ALIGNMENT_PASSES = 4;

function isExactLine(block: AlignedBlock): boolean {
  return block.nativeLen === 1 && block.readingLen === 1;
}

/**
 * Picks the in-order blocks that explain the most words. Between equal explanations it
 * prefers whole-line matches over split or joined ones, then the smallest native gaps, then
 * the earliest lines.
 */
function selectMonotonicBlocks(blocks: readonly AlignedBlock[]): AlignedBlock[] {
  if (blocks.length <= 1) return [...blocks];
  const sorted = [...blocks].sort(
    (a, b) => a.nativeStart - b.nativeStart || a.readingStart - b.readingStart,
  );
  const count = sorted.length;
  const nativeEnd = Int32Array.from(sorted, (block) => block.nativeStart + block.nativeLen);
  const readingEnd = Int32Array.from(sorted, (block) => block.readingStart + block.readingLen);
  const words = new Int32Array(count);
  const exact = new Int32Array(count);
  const gap = new Int32Array(count);
  const first = new Int32Array(count);
  const prev = new Int32Array(count).fill(-1);

  // Chains are compared as if each continued to the same native line.
  const isBetter = (a: number, b: number, gapA: number, gapB: number) =>
    b === -1 ||
    (words[a]! - words[b]! ||
      exact[a]! - exact[b]! ||
      gapB - gapA ||
      first[b]! - first[a]! ||
      b - a) > 0;
  const prefer = (a: number, b: number) =>
    a !== -1 && isBetter(a, b, gap[a]! - nativeEnd[a]!, b === -1 ? 0 : gap[b]! - nativeEnd[b]!)
      ? a
      : b;

  // Prefix maximum over reading ends, holding only chains that end before the current native line.
  const tree = new Int32Array(Math.max(...readingEnd) + 1).fill(-1);
  const byNativeEnd = sorted.map((_, i) => i).sort((a, b) => nativeEnd[a]! - nativeEnd[b]!);
  let ended = 0;
  let best = -1;
  for (let i = 0; i < count; i += 1) {
    const current = sorted[i]!;
    while (nativeEnd[byNativeEnd[ended]!]! <= current.nativeStart) {
      const prior = byNativeEnd[ended++]!;
      for (let at = readingEnd[prior]!; at < tree.length; at += at & -at) {
        tree[at] = prefer(prior, tree[at]!);
      }
    }
    let prior = -1;
    for (let at = current.readingStart; at > 0; at -= at & -at) prior = prefer(tree[at]!, prior);
    prev[i] = prior;
    words[i] = current.words;
    exact[i] = isExactLine(current) ? 1 : 0;
    first[i] = current.nativeStart;
    if (prior !== -1) {
      words[i]! += words[prior]!;
      exact[i]! += exact[prior]!;
      gap[i] = gap[prior]! + current.nativeStart - nativeEnd[prior]!;
      first[i] = first[prior]!;
    }
    if (isBetter(i, best, gap[i]!, best === -1 ? 0 : gap[best]!)) best = i;
  }

  const chosen: AlignedBlock[] = [];
  for (let cursor = best; cursor !== -1; cursor = prev[cursor]!) chosen.push(sorted[cursor]!);
  return chosen.reverse();
}

/**
 * Aligns native PDF text lines against visual reading lines one-to-one, preferring the
 * highest-coverage monotonic alignment with minimal native gaps before matching any
 * residual out-of-order blocks (so real reversals and interleaved columns are still caught
 * while repeated words across columns do not cause false order inversions).
 * Lines repeated too often to compare exhaustively fill the gaps between the other matches.
 */
function alignLines(
  nativeLines: readonly AlignableNativeLine[],
  readingTexts: readonly string[],
): AlignedBlock[] {
  const nativeByFirst = new Map<string, number[]>();
  const nativeCopies = new Map<string, number>();
  nativeLines.forEach(({ text }, i) => {
    if (!text) return;
    const starts = nativeByFirst.get(firstWord(text));
    if (starts) starts.push(i);
    else nativeByFirst.set(firstWord(text), [i]);
    nativeCopies.set(text, (nativeCopies.get(text) ?? 0) + 1);
  });
  const readingByText = new Map<string, number[]>();
  readingTexts.forEach((text, j) => {
    if (!nativeByFirst.has(firstWord(text))) return;
    const starts = readingByText.get(text);
    if (starts) starts.push(j);
    else readingByText.set(text, [j]);
  });

  const blockAt = (i: number, j: number, budget: { steps: number }): AlignedBlock | undefined => {
    const run = matchingRun(
      (offset) => {
        const line = nativeLines[i + offset];
        return offset > 0 && line && !continues(nativeLines[i + offset - 1]!.bounds, line.bounds)
          ? undefined
          : line?.text;
      },
      (offset) => readingTexts[j + offset],
      budget,
    );
    if (!run) return undefined;
    let words = 0;
    for (let k = 0; k < run[0]; k += 1) words += nativeLines[i + k]!.text.split(" ").length;
    return { nativeStart: i, nativeLen: run[0], readingStart: j, readingLen: run[1], words };
  };

  // Compare the rarest lines first and stop as soon as the page proves too repetitive.
  const groups = [...readingByText]
    .map(([text, readingStarts]) => {
      const nativeStarts = nativeByFirst.get(firstWord(text))!;
      return {
        readingStarts,
        nativeStarts,
        pairs: readingStarts.length * nativeStarts.length,
        exactPairs: readingStarts.length * (nativeCopies.get(text) ?? 0),
      };
    })
    .sort((a, b) => a.pairs - b.pairs);
  const candidates: AlignedBlock[] = [];
  const repetitive: number[] = [];
  const searchBudget = { steps: MAX_ALIGNMENT_STEPS };
  let overflow = false;
  for (const { readingStarts, nativeStarts, exactPairs } of groups) {
    const kept = candidates.length;
    overflow ||= kept + exactPairs > MAX_ALIGNMENT_CANDIDATES;
    for (let r = 0; r < readingStarts.length && !overflow; r += 1) {
      for (let n = 0; n < nativeStarts.length && !overflow; n += 1) {
        const block = blockAt(nativeStarts[n]!, readingStarts[r]!, searchBudget);
        if (block) candidates.push(block);
        overflow = candidates.length > MAX_ALIGNMENT_CANDIDATES || searchBudget.steps <= 0;
      }
    }
    if (overflow) {
      candidates.length = kept;
      repetitive.push(...readingStarts);
    }
  }
  repetitive.sort((a, b) => a - b);

  const usedNative = new Uint8Array(nativeLines.length);
  const usedReading = new Uint8Array(readingTexts.length);
  const chosen: AlignedBlock[] = [];
  const take = (block: AlignedBlock) => {
    chosen.push(block);
    usedNative.fill(1, block.nativeStart, block.nativeStart + block.nativeLen);
    usedReading.fill(1, block.readingStart, block.readingStart + block.readingLen);
  };
  const isFree = (block: AlignedBlock) => {
    for (let k = 0; k < block.nativeLen; k += 1)
      if (usedNative[block.nativeStart + k]) return false;
    for (let k = 0; k < block.readingLen; k += 1)
      if (usedReading[block.readingStart + k]) return false;
    return true;
  };
  const fillBudget = { steps: MAX_ALIGNMENT_STEPS };
  const firstFit = (j: number, from: number, to: number): AlignedBlock | undefined => {
    if (usedReading[j]) return undefined;
    const text = readingTexts[j]!;
    let run: AlignedBlock | undefined;
    for (const i of nativeByFirst.get(firstWord(text)) ?? []) {
      if (i < from || usedNative[i]) continue;
      if (i >= to || fillBudget.steps <= 0) break;
      const block = blockAt(i, j, fillBudget);
      if (!block || i + block.nativeLen > to || !isFree(block)) continue;
      if (isExactLine(block) || !nativeCopies.has(text)) return block;
      run ??= block;
    }
    return run;
  };

  const chain = selectMonotonicBlocks(candidates);
  chain.forEach(take);
  let from = 0;
  let following = 0;
  for (const j of repetitive) {
    for (; following < chain.length && chain[following]!.readingStart <= j; following += 1) {
      from = chain[following]!.nativeStart + chain[following]!.nativeLen;
    }
    const block = firstFit(j, from, chain[following]?.nativeStart ?? nativeLines.length);
    if (!block) continue;
    take(block);
    from = block.nativeStart + block.nativeLen;
  }

  // Whatever is left crosses the main alignment, so it was read in another order.
  let remaining = candidates.filter(isFree);
  for (let pass = 1; pass < MAX_ALIGNMENT_PASSES && remaining.length > 0; pass += 1) {
    selectMonotonicBlocks(remaining).forEach(take);
    remaining = remaining.filter(isFree);
  }
  remaining.sort((a, b) => b.words - a.words || a.readingStart - b.readingStart);
  for (const block of remaining) if (isFree(block)) take(block);
  for (const j of repetitive) {
    const block = firstFit(j, 0, nativeLines.length);
    if (block) take(block);
  }
  return chosen.sort((a, b) => a.readingStart - b.readingStart || a.nativeStart - b.nativeStart);
}

// Shorter text, such as a mark or a choice, needs a whole row beside it to count as an echo.
const MIN_ECHO_LENGTH = 20;

function isSubstantive(text: string): boolean {
  return text.length >= MIN_ECHO_LENGTH && /\p{L}/u.test(text);
}

/** Groups blocks that follow each other without a gap in both sequences. */
function contiguousRuns(blocks: readonly AlignedBlock[]): AlignedBlock[] {
  const runs: AlignedBlock[] = [];
  for (const block of blocks) {
    const run = runs.at(-1);
    if (
      run &&
      block.nativeStart === run.nativeStart + run.nativeLen &&
      block.readingStart === run.readingStart + run.readingLen
    ) {
      runs[runs.length - 1] = {
        ...run,
        nativeLen: run.nativeLen + block.nativeLen,
        readingLen: run.readingLen + block.readingLen,
        words: run.words + block.words,
      };
    } else {
      runs.push(block);
    }
  }
  return runs;
}

/** Table text in reading order. Blank entries keep separate tables and rows apart. */
function tableLines(texts: readonly string[]): AlignableNativeLine[] {
  return texts.map((text, id) => ({ id, text }));
}

/**
 * Whether source understanding would keep every line of a cut entry. It drops a segment of bare
 * punctuation, such as closing braces, and can take a number or fraction such as "1/2" at the edge
 * of a segment for a page number. Only edges made by the cut matter: the outer ones were there.
 */
function survivesCut(pieces: readonly string[]): boolean {
  return pieces.every((piece, i) => {
    const lines = piece.split("\n");
    return (
      /[\p{L}\p{N}]/u.test(piece) &&
      (i === 0 || !readsAsPageFurniture(lines[0]!)) &&
      (i === pieces.length - 1 || !readsAsPageFurniture(lines.at(-1)!))
    );
  });
}

interface EchoSource {
  readonly lines: readonly AlignableNativeLine[];
  /** Table rows with two or more populated cells. */
  readonly wholeRows: ReadonlySet<number>;
}

/**
 * Cuts a multi-line entry around lines that also appear, in the same order, in a table or in the
 * printed text. Nothing is removed here: the one-to-one matching that follows decides which piece
 * is an echo. One shared line can be a coincidence, so an entry is only cut around two or more.
 */
function splitAtEchoedLines(entries: readonly string[], sources: readonly EchoSource[]): string[] {
  const parts = entries.flatMap((entry, index) =>
    entry
      .split(/\r?\n/)
      .map((raw, line) => ({ index, line, text: normalizeForComparison(raw) }))
      .filter(({ text }) => text),
  );
  if (parts.length === entries.length) return [...entries];
  const cuts = new Set<number>();
  for (const { lines: source, wholeRows } of sources) {
    const blocks = alignLines(
      source,
      parts.map(({ text }) => text),
    );
    // Runs stop at the edge of an entry and where printed lines leave their column.
    const pieces: AlignedBlock[][] = [];
    for (const block of blocks) {
      const previous = pieces.at(-1)?.at(-1);
      if (
        previous &&
        parts[previous.readingStart]!.index === parts[block.readingStart]!.index &&
        continues(source[block.nativeStart - 1]?.bounds, source[block.nativeStart]!.bounds)
      )
        pieces.at(-1)!.push(block);
      else pieces.push([block]);
    }
    for (const run of pieces.flatMap(contiguousRuns)) {
      const end = run.readingStart + run.readingLen;
      const { index } = parts[run.readingStart]!;
      if (run.readingLen < 2 || parts[end - 1]!.index !== index) continue;
      const echoed = source.slice(run.nativeStart, run.nativeStart + run.nativeLen);
      // A whole row followed by its continuation is distinctive however short it is.
      const hasRowWithNeighbour = echoed.length >= 2 && echoed.some(({ id }) => wholeRows.has(id));
      if (!hasRowWithNeighbour && !isSubstantive(echoed.map(({ text }) => text).join(" ")))
        continue;
      if (parts[run.readingStart - 1]?.index === index) cuts.add(run.readingStart);
      if (parts[end]?.index === index) cuts.add(end);
    }
  }
  const cutLines = new Map<number, number[]>();
  for (const at of [...cuts].sort((a, b) => a - b)) {
    const { index, line } = parts[at]!;
    cutLines.set(index, [...(cutLines.get(index) ?? []), line]);
  }
  return entries.flatMap((entry, index) => {
    const starts = cutLines.get(index);
    if (!starts) return [entry];
    const lines = entry.split(/\r?\n/);
    const pieces = [0, ...starts].map((start, i) =>
      lines.slice(start, starts[i]).join("\n").trimEnd(),
    );
    return survivesCut(pieces) ? pieces : [entry];
  });
}

interface VisualReading {
  assetId: string;
  bounds?: SourceNormalizedBoundingBox;
  lines: readonly string[];
  suppressedIndices: ReadonlySet<number>;
}

function questionNumber(text: string) {
  const match = /^(?:(?:question|q)\s*(\d+)\b|\((\d+)\)|(\d+)[.):](?=\s|$))/i.exec(text.trim());
  return match ? Number(match[1] ?? match[2] ?? match[3]) : undefined;
}

function interleaved(lines: SourceSegment[], items: SourceSegmentEvidence[]) {
  return lines.some(({ text }, i) => {
    const first = questionNumber(text);
    if (first === undefined || questionNumber(lines[i + 1]?.text ?? "") !== first + 1) return false;
    const bounds = (n: number) => {
      const p = items[n]?.provenance;
      return p?.kind === "pdf" ? p.bounds : undefined;
    };
    const left = bounds(i),
      right = bounds(i + 1),
      next = bounds(i + 2);
    if (left && right && next)
      return left.x1 < right.x0 && left.y0 < right.y1 && right.y0 < left.y1 && next.x0 < right.x0;
    const choice = (line: string) => /^\(?([a-h])[.)]\s/i.exec(line)?.[1]?.toLowerCase();
    for (let j = i + 2; j < lines.length; j++) {
      const line = lines[j]!.text.trim();
      if (questionNumber(line) !== undefined) break;
      const label = choice(line);
      if (label && label === choice(lines[j + 1]?.text.trim() ?? "")) return true;
    }
    return false;
  });
}

function hasPunctuationTolerantOrderInversion(
  segments: readonly SourceSegment[],
  evidence: readonly SourceSegmentEvidence[],
  native: readonly number[],
  readings: readonly VisualReading[],
  body: ReadonlySet<string>,
): boolean {
  for (const reading of readings) {
    const nativeBody: AlignableNativeLine[] = [];
    for (const index of native) {
      const segment = segments[index]!;
      const item = evidence[index]!;
      if (
        item.kind !== "text" ||
        item.provenance.kind !== "pdf" ||
        !body.has(segment.id) ||
        !overlaps(item.provenance.bounds, reading.bounds)
      ) {
        continue;
      }
      const text = normalizeIgnoringPunctuation(segment.text);
      if (!text) continue;
      nativeBody.push({ id: index, text, bounds: item.provenance.bounds });
    }
    if (nativeBody.length < 2) continue;
    const readingTexts = reading.lines.map(normalizeIgnoringPunctuation).filter(Boolean);
    const blocks = alignLines(nativeBody, readingTexts);
    for (let i = 1; i < blocks.length; i += 1) {
      if (blocks[i]!.nativeStart < blocks[i - 1]!.nativeStart) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Rechecks the doubt about the PDF's own text order after a page was read visually. The order of
 * two printed lines is settled when one reading holds both, because `applyReadingOrder` has already
 * ruled out a reading that disagrees. Every pair the native layout check doubts must be settled.
 * `printed` holds all native lines of the page, so dropping some cannot hide the original doubt.
 */
function readingSettlesOrder(
  printed: readonly AlignableNativeLine[],
  isKeptBody: (line: AlignableNativeLine) => boolean,
  readings: readonly VisualReading[],
): boolean {
  const lines = printed.filter(isKeptBody);
  const kept = new Set(lines);
  const readBy = new Map<AlignableNativeLine, Set<VisualReading>>();
  for (const reading of readings) {
    const covered = lines.filter((line) => overlaps(line.bounds, reading.bounds));
    const blocks = alignLines(
      covered.map((line) => ({ ...line, text: normalizeIgnoringPunctuation(line.text) })),
      reading.lines.map(normalizeIgnoringPunctuation),
    );
    for (const block of blocks) {
      for (const line of covered.slice(block.nativeStart, block.nativeStart + block.nativeLen))
        readBy.set(line, (readBy.get(line) ?? new Set()).add(reading));
    }
  }
  const isSettled = (a: AlignableNativeLine, b: AlignableNativeLine) =>
    [...(readBy.get(a) ?? [])].some((reading) => readBy.get(b)?.has(reading));
  return (
    lines.every((line, i) => {
      const previous = lines[i - 1];
      return !previous || (line.bounds && previous.bounds) || isSettled(previous, line);
    }) &&
    // Page numbers, repeated margins and dropped lines have no place in the text to get wrong.
    !detectMaterialReadingOrderUncertainty(
      printed,
      (a, b) => !kept.has(a) || !kept.has(b) || isSettled(a, b),
    ).uncertain &&
    // Leaving them out can put two body lines next to each other that need checking too.
    !detectMaterialReadingOrderUncertainty(lines, isSettled).uncertain
  );
}

// Native order is authoritative unless the whole page corroborates a column repair.
// AI-only equations still need placing where the reader saw their text.
function applyReadingOrder(
  segments: SourceSegment[],
  evidence: SourceSegmentEvidence[],
  indices: number[],
  readings: readonly VisualReading[],
  body: ReadonlySet<string>,
): "kept" | "repaired" | "uncertain" {
  const native = indices.filter((i) => evidence[i]!.origin === "native");
  const repair = interleaved(
    native.map((i) => segments[i]!),
    native.map((i) => evidence[i]!),
  );
  if (!readings.length) return repair ? "uncertain" : "kept";
  const positions = new Map<
    string,
    { rank: number; reading: VisualReading; suppressed: boolean; ai: boolean }[]
  >();
  const readingMeta: { reading: VisualReading; baseRank: number; normalized: string[] }[] = [];
  let rank = 0;
  for (const reading of readings) {
    const baseRank = rank;
    const normalized: string[] = [];
    for (let lineIdx = 0; lineIdx < reading.lines.length; lineIdx += 1) {
      const key = normalizeForComparison(reading.lines[lineIdx]!);
      normalized.push(key);
      const ranks = positions.get(key) ?? [];
      ranks.push({
        rank: rank++,
        reading,
        suppressed: reading.suppressedIndices.has(lineIdx),
        ai: false,
      });
      positions.set(key, ranks);
    }
    readingMeta.push({ reading, baseRank, normalized });
  }
  const matches: {
    index: number;
    rank: number;
    reading: VisualReading;
    segment: SourceSegment;
    item: SourceSegmentEvidence;
  }[] = [];
  const anchors = new Set<number>();
  const claimedNative = new Set<number>();
  for (const { reading, baseRank, normalized } of readingMeta) {
    const candidates: AlignableNativeLine[] = [];
    for (const index of native) {
      if (claimedNative.has(index)) continue;
      const item = evidence[index]!;
      if (item.kind !== "text" || item.provenance.kind !== "pdf") continue;
      if (!overlaps(item.provenance.bounds, reading.bounds)) continue;
      candidates.push({
        id: index,
        text: normalizeForComparison(segments[index]!.text),
        bounds: item.provenance.bounds,
      });
    }
    const blocks = alignLines(candidates, normalized);
    for (const block of blocks) {
      const blockRank = baseRank + block.readingStart;
      for (let k = 0; k < block.nativeLen; k += 1) {
        const index = candidates[block.nativeStart + k]!.id;
        claimedNative.add(index);
        matches.push({
          index,
          rank: blockRank,
          reading,
          segment: segments[index]!,
          item: evidence[index]!,
        });
      }
      for (let k = 0; k < block.readingLen; k += 1) {
        anchors.add(baseRank + block.readingStart + k);
      }
    }
  }
  for (const index of indices) {
    const segment = segments[index]!;
    const item = evidence[index]!;
    if (item.origin === "native") {
      if (claimedNative.has(index) || item.kind === "text") continue;
      const values =
        item.kind === "equation" ? [item.equation.displayText, item.equation.latex?.source] : [];
      for (const value of values) {
        if (!value) continue;
        const match = positions
          .get(normalizeForComparison(value))
          ?.find(
            (candidate) =>
              !anchors.has(candidate.rank) &&
              item.provenance.kind === "pdf" &&
              overlaps(item.provenance.bounds, candidate.reading.bounds),
          );
        if (!match) continue;
        claimedNative.add(index);
        anchors.add(match.rank);
        matches.push({ index, rank: match.rank, reading: match.reading, segment, item });
        break;
      }
      continue;
    }
    const values =
      item.kind === "text"
        ? [item.recoveredText ?? segment.text]
        : item.kind === "equation"
          ? [item.equation.displayText, item.equation.latex?.source]
          : [];
    for (const value of values) {
      if (!value) continue;
      const match = positions
        .get(normalizeForComparison(value))
        ?.find(
          (candidate) =>
            !candidate.ai &&
            (item.kind !== "text" || !candidate.suppressed) &&
            item.visualAssetIds?.[0] === candidate.reading.assetId,
        );
      if (!match) continue;
      match.ai = true;
      matches.push({ index, rank: match.rank, reading: match.reading, segment, item });
      break;
    }
  }
  const ordered = [...matches].sort(
    (a, b) =>
      a.rank - b.rank ||
      (a.item.origin === "native" ? 0 : 1) - (b.item.origin === "native" ? 0 : 1) ||
      a.index - b.index,
  );
  const print = ordered.filter((m) => m.item.origin === "native");
  const numbers = print.map((m) => questionNumber(m.segment.text)).filter((n) => n !== undefined);
  const safe =
    repair &&
    print.length === native.length &&
    indices.every((i) => evidence[i]!.kind !== "table") &&
    numbers.every((n, i) => !i || n > numbers[i - 1]!) &&
    !interleaved(
      print.map((m) => m.segment),
      print.map((m) => m.item),
    );
  // Keep native order unless a complete repair is justified. Only insert new
  // lines next to anchors from their own crop. Echoes remain available as evidence.
  const matched = new Set(print.map((m) => m.index));
  const skipped = native.filter((i) => !matched.has(i) && body.has(segments[i]!.id)).reverse();
  const printedBody = print.filter((m) => body.has(m.segment.id));
  let cursor = 0;
  let uncertain =
    !safe &&
    (printedBody.some((m, i) => {
      const previous = printedBody[i - 1];
      return previous?.reading === m.reading && m.index < previous.index;
    }) ||
      hasPunctuationTolerantOrderInversion(segments, evidence, native, readings, body));
  const before = new Map<number, number[]>();
  const after = new Map<number, number[]>();
  const inserted = new Set<number>();
  for (const m of ordered) {
    if (m.item.origin === "native") {
      cursor++;
      continue;
    }
    if (anchors.has(m.rank)) continue;
    const previous = print[cursor - 1];
    const next = print[cursor];
    const start = previous?.reading === m.reading ? previous.index : undefined;
    const end = next?.reading === m.reading ? next.index : undefined;
    if (start === undefined && end === undefined) continue;
    // Page edges are open gaps. Keep skipped content together, stopping
    // before any footer and ignoring lines outside this crop.
    const lastSkipped = skipped.find((i) => {
      if ((start !== undefined && i <= start) || (end !== undefined && i >= end)) return false;
      const p = evidence[i]!.provenance;
      return p.kind === "pdf" && overlaps(p.bounds, m.reading.bounds);
    });
    uncertain ||= lastSkipped !== undefined;
    const useNext = end !== undefined && (start === undefined || lastSkipped !== undefined);
    const anchor = useNext ? end : (lastSkipped ?? start!);
    const side = useNext ? before : after;
    const group = side.get(anchor) ?? [];
    group.push(m.index);
    side.set(anchor, group);
    inserted.add(m.index);
  }
  const remaining = ordered.filter((m) => m.item.origin === "ai" && !inserted.has(m.index));
  const order = new Map<number, number>();
  if (safe) native.forEach((index, i) => order.set(index, print[i]!.index));
  let next = 0;
  for (const m of matches)
    if (m.item.origin === "ai" && !inserted.has(m.index))
      order.set(m.index, remaining[next++]!.index);
  const output = indices
    .filter((i) => !inserted.has(i))
    .flatMap((i) => {
      const index = order.get(i) ?? i;
      return [...(before.get(index) ?? []), index, ...(after.get(index) ?? [])];
    })
    .map((i) => ({ segment: segments[i]!, item: evidence[i]! }));
  output.forEach(({ segment, item }, i) => {
    segments[indices[i]!] = segment;
    evidence[indices[i]!] = item;
  });
  if (uncertain || (repair && !safe)) return "uncertain";
  return safe ? "repaired" : "kept";
}

function boxesMatchWithinEpsilon(
  a: SourceNormalizedBoundingBox,
  b: SourceNormalizedBoundingBox,
): boolean {
  return (
    Math.abs(a.x0 - b.x0) <= BOX_MATCH_EPSILON &&
    Math.abs(a.y0 - b.y0) <= BOX_MATCH_EPSILON &&
    Math.abs(a.x1 - b.x1) <= BOX_MATCH_EPSILON &&
    Math.abs(a.y1 - b.y1) <= BOX_MATCH_EPSILON
  );
}

function pdfProvenanceMatches(a: SourcePdfProvenance, b: SourcePdfProvenance): boolean {
  if (a.pageNumber !== b.pageNumber || a.granularity !== b.granularity) {
    return false;
  }
  if (a.granularity === "page") {
    return true;
  }
  if ((a.regionId ?? undefined) !== (b.regionId ?? undefined)) {
    return false;
  }
  if (!a.bounds || !b.bounds) {
    return false;
  }
  return boxesMatchWithinEpsilon(a.bounds, b.bounds);
}

function provenanceMatches(a: SourceDetailedProvenance, b: SourceDetailedProvenance): boolean {
  return a.kind === "pdf" && b.kind === "pdf"
    ? pdfProvenanceMatches(a, b)
    : isDeepStrictEqual(a, b);
}

function visualAssetsMatch(expected: SourceVisualAsset, actual: SourceVisualAsset): boolean {
  if (
    normalizeUuid(expected.id) !== normalizeUuid(actual.id) ||
    expected.kind !== actual.kind ||
    expected.mimeType !== actual.mimeType ||
    expected.sha256.toLowerCase() !== actual.sha256.toLowerCase() ||
    expected.byteLength !== actual.byteLength ||
    expected.widthPx !== actual.widthPx ||
    expected.heightPx !== actual.heightPx
  ) {
    return false;
  }
  if (expected.provenance.kind !== "pdf" && !isDeepStrictEqual(expected, actual)) return false;
  return provenanceMatches(expected.provenance, actual.provenance);
}

function normalizeChartType(rawChartType: string): {
  readonly chartType: SourceChartType;
  readonly limitation?: string;
} {
  const trimmed = rawChartType.trim();
  const lowered = trimmed.toLowerCase().replace(/\s+/g, " ");
  switch (lowered) {
    case "bar":
    case "bar chart":
    case "bar graph":
    case "grouped bar":
    case "grouped bar chart":
    case "stacked bar":
    case "stacked bar chart":
    case "column":
    case "column chart":
      return lowered === "bar"
        ? { chartType: "bar" }
        : {
            chartType: "bar",
            limitation: `Provider chart type "${trimmed}" was normalized to canonical chart type "bar".`,
          };
    case "line":
    case "line chart":
    case "line graph":
      return { chartType: "line" };
    case "scatter":
    case "scatter plot":
    case "scatter chart":
      return { chartType: "scatter" };
    case "pie":
    case "pie chart":
      return { chartType: "pie" };
    case "area":
    case "area chart":
      return { chartType: "area" };
    case "histogram":
      return { chartType: "histogram" };
    case "box":
    case "box plot":
    case "boxplot":
    case "box-and-whisker":
      return { chartType: "box" };
    case "other":
      return { chartType: "other" };
    default:
      return {
        chartType: "other",
        limitation: `Provider chart type "${trimmed}" is not in the canonical chartType enum; recorded as "other".`,
      };
  }
}

interface PendingWarningRef {
  readonly kind: "existing" | "new";
  readonly existingIndex?: number;
  readonly warning?: ExtractionWarning;
}

interface PendingExtractionLoss {
  readonly reason: SourceEvidenceExtractionLoss["reason"];
  readonly explanation: string;
  readonly warningRef: PendingWarningRef;
}

interface PendingAiSegment {
  readonly position: number;
  readonly locator?: SourceSegment["locator"];
  readonly kind: SourceSegmentEvidence["kind"];
  readonly buildEvidence: (
    segmentId: string,
    resolveWarningIndex: (ref: PendingWarningRef) => number,
  ) => SourceSegmentEvidence;
}

interface NormalizedTableResult {
  readonly table?: SourceTable;
  readonly hasUnreadableCells: boolean;
  readonly unreadableCoords: readonly string[];
  readonly hasMissingCells: boolean;
  readonly missingCoords: readonly string[];
  readonly limitations: readonly string[];
  readonly structuredEchoStrings: readonly string[];
  /** Populated cells of each row, including rows that only continue the one above. */
  readonly structuredEchoRows: readonly (readonly string[])[];
}

function normalizeExtractedTable(rawTable: ExtractedTableV2): NormalizedTableResult {
  const limitations: string[] = [];
  const structuredEchoStrings: string[] = [];
  const structuredEchoRows: string[][] = [];

  const hasHeaders = rawTable.headers.length > 0;
  const maxRowWidth = rawTable.rows.reduce((max, row) => Math.max(max, row.length), 0);
  const columnCount = Math.max(rawTable.headers.length, maxRowWidth);
  const rowCount = (hasHeaders ? 1 : 0) + rawTable.rows.length;

  if (columnCount === 0 || rowCount === 0) {
    return {
      hasUnreadableCells: false,
      unreadableCoords: [],
      hasMissingCells: true,
      missingCoords: [],
      limitations: [
        "Provider returned an empty table without columns or rows; omitted from canonical table evidence.",
      ],
      structuredEchoStrings,
      structuredEchoRows,
    };
  }

  if (
    rowCount > MAX_SOURCE_TABLE_ROWS ||
    columnCount > MAX_SOURCE_TABLE_COLUMNS ||
    rowCount * columnCount > MAX_SOURCE_TABLE_GRID_SLOTS
  ) {
    return {
      hasUnreadableCells: false,
      unreadableCoords: [],
      hasMissingCells: false,
      missingCoords: [],
      limitations: [
        `Table dimensions (${rowCount}x${columnCount}) exceed canonical SourceTable contract limits (${MAX_SOURCE_TABLE_ROWS} rows, ${MAX_SOURCE_TABLE_COLUMNS} columns, ${MAX_SOURCE_TABLE_GRID_SLOTS} grid slots).`,
      ],
      structuredEchoStrings,
      structuredEchoRows,
    };
  }

  const cells: SourceTableCell[] = [];
  const unreadableCoords: string[] = [];
  const missingCoords: string[] = [];
  let readableTextCells = 0;

  if (hasHeaders) {
    const headerTokens: string[] = [];
    for (let colIndex = 0; colIndex < columnCount; colIndex += 1) {
      const column = colIndex + 1;
      if (colIndex < rawTable.headers.length) {
        const rawHeader = rawTable.headers[colIndex]!;
        if (rawHeader.trim().length > 0) {
          readableTextCells += 1;
          headerTokens.push(normalizeForComparison(rawHeader));
          cells.push({
            row: 1,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "header",
            content: { state: "text", text: rawHeader },
          });
        } else {
          cells.push({
            row: 1,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "header",
            content: { state: "empty" },
          });
        }
      } else {
        missingCoords.push(`r1c${column}`);
        cells.push({
          row: 1,
          column,
          rowSpan: 1,
          columnSpan: 1,
          role: "header",
          content: { state: "empty" },
        });
      }
    }
    if (headerTokens.length > 0) {
      structuredEchoRows.push(headerTokens);
    }
  }

  const dataRowOffset = hasHeaders ? 2 : 1;
  for (let rowIndex = 0; rowIndex < rawTable.rows.length; rowIndex += 1) {
    const row = rawTable.rows[rowIndex]!;
    const canonicalRow = dataRowOffset + rowIndex;
    const rowTextTokens: string[] = [];

    for (let colIndex = 0; colIndex < columnCount; colIndex += 1) {
      const column = colIndex + 1;
      const coord = `r${canonicalRow}c${column}`;

      if (colIndex >= row.length) {
        missingCoords.push(coord);
        cells.push({
          row: canonicalRow,
          column,
          rowSpan: 1,
          columnSpan: 1,
          role: "data",
          content: { state: "empty" },
        });
        continue;
      }

      const rawCell = row[colIndex]!;
      switch (rawCell.status) {
        case "present":
          if (rawCell.displayText.trim().length > 0) {
            readableTextCells += 1;
            rowTextTokens.push(normalizeForComparison(rawCell.displayText));
            cells.push({
              row: canonicalRow,
              column,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "text", text: rawCell.displayText },
            });
          } else {
            missingCoords.push(coord);
            limitations.push(
              `Cell ${coord} was marked "present" with blank displayText; treated as missing rather than intentionally blank.`,
            );
            cells.push({
              row: canonicalRow,
              column,
              rowSpan: 1,
              columnSpan: 1,
              role: "data",
              content: { state: "empty" },
            });
          }
          break;
        case "blank":
          cells.push({
            row: canonicalRow,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "empty" },
          });
          break;
        case "missing":
          missingCoords.push(coord);
          cells.push({
            row: canonicalRow,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "empty" },
          });
          break;
        case "unreadable":
          unreadableCoords.push(coord);
          cells.push({
            row: canonicalRow,
            column,
            rowSpan: 1,
            columnSpan: 1,
            role: "data",
            content: { state: "unreadable" },
          });
          break;
      }
    }

    if (rowTextTokens.length > 0) {
      structuredEchoRows.push(rowTextTokens);
    }
  }

  if (missingCoords.length > 0) {
    limitations.push(
      `Missing table cell(s) at ${missingCoords.join(", ")} are represented as empty grid slots because the canonical table cell schema does not define a separate "missing" state; do not treat these cells as intentionally blank.`,
    );
  }
  if (unreadableCoords.length > 0) {
    limitations.push(
      `Unreadable table cell(s) detected at ${unreadableCoords.join(", ")}; visual recovery could not verify their content.`,
    );
  }

  if (readableTextCells === 0) {
    limitations.push(
      "Table contained no readable text cells and could not be emitted as canonical SourceTable evidence.",
    );
    return {
      hasUnreadableCells: unreadableCoords.length > 0,
      unreadableCoords,
      hasMissingCells: missingCoords.length > 0,
      missingCoords,
      limitations,
      structuredEchoStrings: [],
      structuredEchoRows: [],
    };
  }

  const caption =
    rawTable.caption !== null && rawTable.caption.trim().length > 0 ? rawTable.caption : undefined;
  if (caption !== undefined) {
    structuredEchoStrings.push(normalizeForComparison(caption));
  }

  const candidate: SourceTable = {
    rowCount,
    columnCount,
    cells,
    ...(caption !== undefined ? { caption } : {}),
  };

  const parsed = SourceTableSchema.safeParse(candidate);
  if (!parsed.success) {
    limitations.push(
      "Table observation failed canonical SourceTable validation and was omitted rather than coerced.",
    );
    return {
      hasUnreadableCells: unreadableCoords.length > 0,
      unreadableCoords,
      hasMissingCells: missingCoords.length > 0,
      missingCoords,
      limitations,
      structuredEchoStrings: [],
      structuredEchoRows: [],
    };
  }

  return {
    table: parsed.data,
    hasUnreadableCells: unreadableCoords.length > 0,
    unreadableCoords,
    hasMissingCells: missingCoords.length > 0,
    missingCoords,
    limitations,
    structuredEchoStrings,
    structuredEchoRows,
  };
}

interface NormalizedEquationResult {
  readonly equation?: SourceEquation;
  readonly uncertainty?: SourceEvidenceUncertainty;
  readonly limitations: readonly string[];
  readonly hadValidationFailure: boolean;
  readonly structuredEchoStrings: readonly string[];
}

function normalizeEquation(rawExpr: MathematicalExpressionV2): NormalizedEquationResult {
  const limitations: string[] = [];
  const structuredEchoStrings: string[] = [];
  let hadValidationFailure = false;

  const latexCandidate = { source: rawExpr.latex, derivation: "inferred" as const };
  const validLatex = SourceEquationLatexSchema.safeParse(latexCandidate);
  if (!validLatex.success) {
    hadValidationFailure = true;
    limitations.push(
      "Inferred LaTeX expression did not satisfy canonical mathematical content validation and was omitted without speculative repair.",
    );
  }

  const validDisplay = SourceEquationSchema.safeParse({ displayText: rawExpr.displayText });
  if (!validDisplay.success) {
    hadValidationFailure = true;
    limitations.push(
      "Equation displayText did not satisfy canonical mathematical content validation and was omitted without speculative repair.",
    );
  }

  const noteText = rawExpr.notes !== null && rawExpr.notes.trim().length > 0 ? rawExpr.notes : null;
  const uncertainty: SourceEvidenceUncertainty | undefined = rawExpr.uncertain
    ? {
        level: "medium",
        notes: [
          noteText ??
            "Visual extraction provider flagged this mathematical expression as uncertain.",
        ],
      }
    : undefined;

  if (noteText !== null && !rawExpr.uncertain) {
    limitations.push(noteText);
  }

  if (!validLatex.success && !validDisplay.success) {
    return {
      uncertainty,
      limitations,
      hadValidationFailure: true,
      structuredEchoStrings,
    };
  }

  const candidate: SourceEquation = {
    ...(validDisplay.success ? { displayText: rawExpr.displayText } : {}),
    ...(validLatex.success ? { latex: validLatex.data } : {}),
    ...(rawExpr.isApproximated ? { isApproximate: true } : {}),
  };

  const parsed = SourceEquationSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      uncertainty,
      limitations: [
        ...limitations,
        "Mathematical expression failed canonical SourceEquation validation and was omitted.",
      ],
      hadValidationFailure: true,
      structuredEchoStrings,
    };
  }

  if (parsed.data.displayText !== undefined) {
    structuredEchoStrings.push(normalizeForComparison(parsed.data.displayText));
  }
  if (parsed.data.latex !== undefined) {
    structuredEchoStrings.push(normalizeForComparison(parsed.data.latex.source));
  }

  return {
    equation: parsed.data,
    uncertainty,
    limitations,
    hadValidationFailure,
    structuredEchoStrings,
  };
}

interface NormalizedFigureResult {
  readonly figure?: SourceFigureObservation;
  readonly limitations: readonly string[];
  readonly hasUnsupportedSemantics: boolean;
  readonly hasUnreadableElements: boolean;
  readonly structuredEchoStrings: readonly string[];
}

function normalizeFigure(
  observation: VisualExtractionPayloadV2,
  unreadableEntries: readonly string[],
): NormalizedFigureResult {
  const limitations: string[] = [];
  const structuredEchoStrings: string[] = [];
  let hasUnsupportedSemantics = false;

  const isFigureClassification =
    observation.contentClassification === "diagram" ||
    observation.contentClassification === "flowchart";

  if (
    observation.observableComponents.length === 0 &&
    observation.observableRelationships.length === 0
  ) {
    return {
      limitations,
      hasUnsupportedSemantics: false,
      hasUnreadableElements: false,
      structuredEchoStrings,
    };
  }

  const components: SourceFigureComponent[] = [];
  const componentIdSet = new Set<string>();
  const visibleLabels: string[] = [];

  for (const rawComp of observation.observableComponents) {
    const id = rawComp.id.trim();
    if (id.length === 0 || componentIdSet.has(id)) {
      hasUnsupportedSemantics = true;
      limitations.push(
        `Omitted figure component with invalid or duplicate id "${rawComp.id}" rather than fabricating an identifier.`,
      );
      continue;
    }

    const kind = rawComp.componentType.trim();
    let label: string;
    if (rawComp.label.trim().length > 0) {
      label = rawComp.label;
      visibleLabels.push(rawComp.label);
      if (isFigureClassification) {
        structuredEchoStrings.push(normalizeForComparison(rawComp.label));
      }
    } else if (kind.length > 0) {
      label = kind;
      limitations.push(
        `Figure component "${id}" had no visible text label; retained componentType "${kind}" as structural label.`,
      );
    } else {
      hasUnsupportedSemantics = true;
      limitations.push(`Omitted unlabeled figure component "${id}" without visible text or type.`);
      continue;
    }

    const approximateValue =
      rawComp.approximatedValue !== null && rawComp.approximatedValue.trim().length > 0
        ? rawComp.approximatedValue
        : undefined;

    componentIdSet.add(id);
    components.push({
      id,
      label,
      ...(kind.length > 0 ? { kind } : {}),
      ...(approximateValue !== undefined ? { approximateValue } : {}),
    });
  }

  const relationships: SourceFigureRelationship[] = [];
  for (const rawRel of observation.observableRelationships) {
    const fromId = rawRel.from.trim();
    const toId = rawRel.to.trim();
    if (!componentIdSet.has(fromId) || !componentIdSet.has(toId)) {
      hasUnsupportedSemantics = true;
      limitations.push(
        `Omitted figure relationship ("${rawRel.from}" -> "${rawRel.to}") because one or both endpoints do not match observed figure components.`,
      );
      continue;
    }

    let direction: SourceFigureRelationship["direction"];
    if (rawRel.direction === "directed") {
      direction = "directed";
    } else if (rawRel.direction === "undirected") {
      direction = "undirected";
    } else {
      // Canonical SourceFigureRelationshipDirectionSchema supports "directed" | "undirected" | "unknown".
      // Preserve explicit limitation rather than silently dropping directionality or inventing extra edges.
      direction = "unknown";
      hasUnsupportedSemantics = true;
      limitations.push(
        `Bidirectional relationship between "${fromId}" and "${toId}" (relationType "${rawRel.relationType}") cannot be directly represented in the canonical direction enum; preserved with direction "unknown".`,
      );
    }

    const relLabel =
      rawRel.label !== null && rawRel.label.trim().length > 0
        ? rawRel.label
        : rawRel.relationType.trim().length > 0
          ? rawRel.relationType.trim()
          : undefined;

    relationships.push({
      fromComponentId: fromId,
      toComponentId: toId,
      direction,
      ...(relLabel !== undefined ? { label: relLabel } : {}),
    });
  }

  const dedupedVisibleLabels = deduplicateNonEmptyStrings(visibleLabels);
  const candidate: SourceFigureObservation = {
    visibleLabels: dedupedVisibleLabels,
    components,
    relationships,
    ...(unreadableEntries.length > 0 ? { unreadableElements: [...unreadableEntries] } : {}),
  };

  const parsed = SourceFigureObservationSchema.safeParse(candidate);
  if (!parsed.success) {
    hasUnsupportedSemantics = true;
    limitations.push(
      "Figure observation failed canonical SourceFigureObservation validation and was omitted.",
    );
    return {
      limitations,
      hasUnsupportedSemantics,
      hasUnreadableElements: unreadableEntries.length > 0,
      structuredEchoStrings: [],
    };
  }

  return {
    figure: parsed.data,
    limitations,
    hasUnsupportedSemantics,
    hasUnreadableElements: unreadableEntries.length > 0,
    structuredEchoStrings,
  };
}

interface NormalizedChartResult {
  readonly chart?: SourceChartObservation;
  readonly uncertainty?: SourceEvidenceUncertainty;
  readonly limitations: readonly string[];
  readonly hasUnsupportedSemantics: boolean;
  readonly structuredEchoStrings: readonly string[];
}

function normalizeChart(rawChart: ChartObservationV2): NormalizedChartResult {
  const limitations: string[] = [];
  const structuredEchoStrings: string[] = [];
  let hasUnsupportedSemantics = false;

  const { chartType, limitation: chartTypeLimitation } = normalizeChartType(rawChart.chartType);
  if (chartTypeLimitation !== undefined) {
    limitations.push(chartTypeLimitation);
  }

  const title =
    rawChart.title !== null && rawChart.title.trim().length > 0 ? rawChart.title : undefined;
  if (title !== undefined) {
    structuredEchoStrings.push(normalizeForComparison(title));
  }

  let xAxis: SourceChartAxis | undefined;
  let yAxis: SourceChartAxis | undefined;

  for (const axis of rawChart.axes) {
    const label = axis.label !== null && axis.label.trim().length > 0 ? axis.label : undefined;
    const unit = axis.units !== null && axis.units.trim().length > 0 ? axis.units : undefined;
    const ticks = deduplicateNonEmptyStrings(axis.tickLabels);
    const canonicalAxis: SourceChartAxis = {
      ...(label !== undefined ? { label } : {}),
      ...(unit !== undefined ? { unit } : {}),
      ...(ticks.length > 0 ? { ticks } : {}),
      scaleAvailable: ticks.length > 0,
    };

    if (axis.axisRole === "x" && xAxis === undefined) {
      xAxis = canonicalAxis;
    } else if (axis.axisRole === "y" && yAxis === undefined) {
      yAxis = canonicalAxis;
    } else {
      hasUnsupportedSemantics = true;
      const parts = [
        `role=${axis.axisRole}`,
        ...(label !== undefined ? [`label="${label}"`] : []),
        ...(unit !== undefined ? [`units="${unit}"`] : []),
        ...(ticks.length > 0 ? [`ticks=[${ticks.join(", ")}]`] : []),
      ];
      limitations.push(
        `Additional chart axis (${parts.join(", ")}) cannot be mapped directly into xAxis/yAxis without altering axis semantics; retained as limitation.`,
      );
    }
  }

  const seriesLabels = deduplicateNonEmptyStrings(rawChart.seriesLabels);
  const trends = deduplicateNonEmptyStrings(rawChart.observableTrends);
  const observedValues: SourceChartDataPoint[] = [];

  const basisText = yAxis?.scaleAvailable
    ? "Visual estimation from plotted chart axis scale"
    : "Visual estimation from plotted chart without verified axis scale";

  for (const rawApprox of rawChart.approximatedValues) {
    const trimmed = rawApprox.trim();
    if (trimmed.length === 0) {
      continue;
    }

    // Never convert approximated values into precision: "exact".
    // Only structure into SourceChartDataPoint (precision: "approximate") when there is no
    // multi-series ambiguity and the entry explicitly separates category and estimate.
    const pairMatch = /^([^:=]{1,120}?)\s*[:=]\s*(.+)$/.exec(trimmed);
    if (seriesLabels.length <= 1 && pairMatch !== null) {
      const category = pairMatch[1]!.trim();
      const estimate = pairMatch[2]!.trim();
      if (category.length > 0 && estimate.length > 0) {
        observedValues.push({
          precision: "approximate",
          category,
          ...(seriesLabels.length === 1 ? { series: seriesLabels[0]! } : {}),
          estimate,
          basis: basisText,
        });
        continue;
      }
    }

    hasUnsupportedSemantics = true;
    limitations.push(
      `Approximate chart observation retained as limitation to avoid inventing category, series, or estimation-basis bindings: ${trimmed}`,
    );
  }

  const uncertainty: SourceEvidenceUncertainty | undefined = rawChart.uncertain
    ? {
        level: "medium",
        notes: ["Visual extraction provider flagged this chart observation as uncertain."],
      }
    : undefined;

  const candidate: SourceChartObservation = {
    chartType,
    ...(title !== undefined ? { title } : {}),
    ...(xAxis !== undefined ? { xAxis } : {}),
    ...(yAxis !== undefined ? { yAxis } : {}),
    ...(seriesLabels.length > 0 ? { seriesLabels } : {}),
    observedValues,
    ...(trends.length > 0 ? { trends } : {}),
  };

  const parsed = SourceChartObservationSchema.safeParse(candidate);
  if (!parsed.success) {
    hasUnsupportedSemantics = true;
    limitations.push(
      "Chart observation lacked sufficient canonical observable fields and was omitted rather than fabricated.",
    );
    return {
      uncertainty,
      limitations,
      hasUnsupportedSemantics,
      structuredEchoStrings: [],
    };
  }

  return {
    chart: parsed.data,
    uncertainty,
    limitations,
    hasUnsupportedSemantics,
    structuredEchoStrings,
  };
}

function validateTargetAgreement(
  result: HybridVisualTargetResult,
  jobId: string,
  nativeDocument: SourceDocument,
  unresolvedById: ReadonlyMap<string, UnresolvedSourceVisual>,
  assetById: ReadonlyMap<string, SourceVisualAsset>,
): {
  readonly unresolved: UnresolvedSourceVisual;
  readonly asset?: SourceVisualAsset;
  readonly aiProvenance?: SourceAiExtractionProvenance;
} {
  const { target } = result;
  if (!UuidV4Schema.safeParse(target.jobId).success) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      "Visual target jobId must be a valid UUID v4.",
    );
  }
  if (normalizeUuid(target.jobId) !== normalizeUuid(jobId)) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Visual target jobId "${target.jobId}" disagrees with ingestion jobId "${jobId}".`,
    );
  }
  if (
    !UuidV4Schema.safeParse(target.prospectiveSourceId).success ||
    normalizeUuid(target.prospectiveSourceId) !== normalizeUuid(nativeDocument.id)
  ) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Visual target prospectiveSourceId "${target.prospectiveSourceId}" disagrees with native SourceDocument id "${nativeDocument.id}".`,
    );
  }

  const unresolved = unresolvedById.get(normalizeUuid(target.unresolvedVisualId));
  if (!unresolved) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Visual target unresolvedVisualId "${target.unresolvedVisualId}" does not exist in native SourceDocument.`,
    );
  }
  let canonicalAsset: SourceVisualAsset | undefined;
  if (target.visualAsset !== undefined) {
    const parsedTargetAsset = SourceVisualAssetSchema.safeParse(target.visualAsset);
    if (!parsedTargetAsset.success) {
      throw new VisualNormalizationError(
        "ASSET_MISMATCH",
        "Visual target descriptor failed SourceVisualAssetSchema validation.",
        { cause: parsedTargetAsset.error },
      );
    }
    canonicalAsset = assetById.get(normalizeUuid(parsedTargetAsset.data.id));
    if (!canonicalAsset || !visualAssetsMatch(canonicalAsset, parsedTargetAsset.data)) {
      throw new VisualNormalizationError(
        "ASSET_MISMATCH",
        `Visual asset "${parsedTargetAsset.data.id}" is missing from native SourceDocument or disagrees on hash, dimensions, byteLength, or provenance.`,
      );
    }
    if (canonicalAsset.mimeType !== "image/png") {
      throw new VisualNormalizationError(
        "ASSET_MISMATCH",
        `Visual asset "${canonicalAsset.id}" has unsupported mimeType "${canonicalAsset.mimeType}".`,
      );
    }
    if (
      (unresolved.provenance.kind !== "pdf" || unresolved.visualAssetIds !== undefined) &&
      !unresolved.visualAssetIds?.some(
        (id) => normalizeUuid(id) === normalizeUuid(canonicalAsset!.id),
      )
    ) {
      throw new VisualNormalizationError(
        "ASSET_MISMATCH",
        `Visual asset "${canonicalAsset.id}" is not associated with unresolved visual "${unresolved.id}".`,
      );
    }
  }

  const parsedExpectedProv = SourceDetailedProvenanceSchema.safeParse(target.expectedProvenance);
  if (!parsedExpectedProv.success) {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      "Visual target expectedProvenance failed SourceDetailedProvenanceSchema validation.",
      { cause: parsedExpectedProv.error },
    );
  }
  if (!provenanceMatches(unresolved.provenance, parsedExpectedProv.data)) {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      `Visual target provenance disagrees with native unresolved visual "${unresolved.id}".`,
    );
  }
  if (
    parsedExpectedProv.data.kind === "pdf" &&
    parsedExpectedProv.data.granularity === "region" &&
    parsedExpectedProv.data.regionId !== undefined &&
    target.regionId !== undefined &&
    parsedExpectedProv.data.regionId !== target.regionId
  ) {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      `Visual target regionId "${target.regionId}" disagrees with provenance regionId "${parsedExpectedProv.data.regionId}".`,
    );
  }

  if (unresolved.provenance.kind !== "pdf") {
    if (
      (target.regionId !== undefined && target.regionId !== unresolved.id) ||
      (canonicalAsset !== undefined &&
        !provenanceMatches(canonicalAsset.provenance, unresolved.provenance))
    ) {
      throw new VisualNormalizationError(
        "PROVENANCE_MISMATCH",
        "Office target differs from its prepared image occurrence.",
      );
    }
  }
  if (result.kind === "unresolved") {
    return { unresolved, ...(canonicalAsset !== undefined ? { asset: canonicalAsset } : {}) };
  }

  if (canonicalAsset === undefined) {
    throw new VisualNormalizationError(
      "ASSET_MISMATCH",
      "AI-derived visual observation requires a verified SourceVisualAsset descriptor.",
    );
  }

  // Strict trust checks for AI-derived observation evidence (Sections 5.8 & 5.9).
  const { provenance, observation } = result;
  if (provenance.providerKind === "development-mock" || provenance.isMockDerived) {
    throw new VisualNormalizationError(
      "MOCK_EVIDENCE_PROHIBITED",
      "Development mock visual extraction output cannot be normalized into genuine canonical AI source evidence.",
    );
  }

  const parsedObservation = VisualExtractionPayloadV2Schema.safeParse(observation);
  if (!parsedObservation.success) {
    throw new VisualNormalizationError(
      "INVALID_OBSERVATION_PAYLOAD",
      "Visual extraction observation failed strict VisualExtractionPayloadV2Schema validation.",
      { cause: parsedObservation.error },
    );
  }

  if (normalizeUuid(provenance.jobId) !== normalizeUuid(target.jobId)) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Observation provenance jobId "${provenance.jobId}" disagrees with target jobId "${target.jobId}".`,
    );
  }
  if (normalizeUuid(provenance.prospectiveSourceId) !== normalizeUuid(target.prospectiveSourceId)) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Observation provenance prospectiveSourceId "${provenance.prospectiveSourceId}" disagrees with target prospectiveSourceId "${target.prospectiveSourceId}".`,
    );
  }
  if (normalizeUuid(provenance.unresolvedVisualId) !== normalizeUuid(target.unresolvedVisualId)) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Observation provenance unresolvedVisualId "${provenance.unresolvedVisualId}" disagrees with target unresolvedVisualId "${target.unresolvedVisualId}".`,
    );
  }
  if (provenance.regionId !== target.regionId || observation.regionId !== target.regionId) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      `Observation regionId ("${observation.regionId}" / "${provenance.regionId}") disagrees with authoritative target regionId "${target.regionId}".`,
    );
  }
  if (normalizeUuid(provenance.visualAssetId) !== normalizeUuid(canonicalAsset.id)) {
    throw new VisualNormalizationError(
      "ASSET_MISMATCH",
      `Observation provenance visualAssetId "${provenance.visualAssetId}" disagrees with verified asset "${canonicalAsset.id}".`,
    );
  }
  if (
    provenance.imageSha256.toLowerCase() !== canonicalAsset.sha256.toLowerCase() ||
    provenance.imageWidthPx !== canonicalAsset.widthPx ||
    provenance.imageHeightPx !== canonicalAsset.heightPx ||
    provenance.imageByteLength !== canonicalAsset.byteLength
  ) {
    throw new VisualNormalizationError(
      "ASSET_MISMATCH",
      `Observation image integrity metadata (${provenance.imageWidthPx}x${provenance.imageHeightPx}, ${provenance.imageByteLength}B) disagrees with verified visual asset "${canonicalAsset.id}".`,
    );
  }
  if (!provenanceMatches(provenance.sourceProvenance, parsedExpectedProv.data)) {
    throw new VisualNormalizationError(
      "PROVENANCE_MISMATCH",
      `Observation sourceProvenance disagrees with expected target provenance for "${target.unresolvedVisualId}".`,
    );
  }

  // Never fabricate returned model metadata: use actual returnedModelVersion when present,
  // otherwise use actual requestedModel.
  const attributedModel =
    provenance.returnedModelVersion !== null && provenance.returnedModelVersion.trim().length > 0
      ? provenance.returnedModelVersion.trim()
      : provenance.requestedModel.trim();

  const parsedAiProvenance = SourceAiExtractionProvenanceSchema.safeParse({
    provider: provenance.providerName,
    model: attributedModel,
    ...(provenance.promptVersion.trim().length > 0
      ? { promptVersion: provenance.promptVersion }
      : {}),
    ...(provenance.responseSchemaVersion.trim().length > 0
      ? { responseSchemaVersion: provenance.responseSchemaVersion }
      : {}),
  });
  if (!parsedAiProvenance.success) {
    throw new VisualNormalizationError(
      "MOCK_EVIDENCE_PROHIBITED",
      "AI extraction provenance failed canonical SourceAiExtractionProvenanceSchema validation (mock or invalid provider/model attribution is prohibited).",
      { cause: parsedAiProvenance.error },
    );
  }

  return {
    unresolved,
    asset: canonicalAsset,
    aiProvenance: parsedAiProvenance.data,
  };
}

function warningCodeForUnresolvedReason(
  reasonCode: UnresolvedSourceVisualReasonCode,
): ExtractionWarningCode {
  if (reasonCode === "UNREADABLE_SOURCE") {
    return "UNREADABLE_CONTENT";
  }
  if (reasonCode === "OTHER_LIMITATION") {
    return "OTHER_LIMITATION";
  }
  return "OMITTED_VISUAL_CONTENT";
}

function evidencePosition(provenance: SourceDetailedProvenance): number | undefined {
  switch (provenance.kind) {
    case "pdf":
      return provenance.pageNumber;
    case "pptx":
      return provenance.slideNumber;
    case "docx":
      return provenance.structuralOrder;
  }
}

function evidenceLocator(provenance: SourceDetailedProvenance): SourceSegment["locator"] {
  switch (provenance.kind) {
    case "pdf":
      return { kind: "pdf-page", pageNumber: provenance.pageNumber };
    case "pptx":
      return { kind: "pptx-slide", slideNumber: provenance.slideNumber };
    case "docx":
      return provenance.paragraphNumber === undefined
        ? undefined
        : { kind: "docx-paragraph", paragraphNumber: provenance.paragraphNumber };
  }
}

function evidenceLocationLabel(provenance: SourceDetailedProvenance): string {
  switch (provenance.kind) {
    case "pdf":
      return "Page " + provenance.pageNumber;
    case "pptx":
      return "Slide " + provenance.slideNumber;
    case "docx":
      return provenance.paragraphNumber === undefined
        ? "DOCX body"
        : "Paragraph " + provenance.paragraphNumber;
  }
}

const EMBEDDED_IMAGE_LIMITATION =
  "Recovered from embedded image pixels. Placement, cropping, and transformations in the document were not verified.";

function sameOfficeOccurrence(a: SourceDetailedProvenance, b: SourceDetailedProvenance): boolean {
  if (a.kind === "docx" && b.kind === "docx") {
    return a.sourcePart === b.sourcePart && a.section === b.section && a.elementId === b.elementId;
  }
  if (a.kind === "pptx" && b.kind === "pptx") {
    return (
      a.shapeId !== undefined &&
      a.shapeId === b.shapeId &&
      a.sourcePart === b.sourcePart &&
      a.section === b.section &&
      a.slideNumber === b.slideNumber
    );
  }
  return false;
}

/**
 * Deterministically normalizes validated hybrid visual extraction outputs into a canonical
 * PF-04.2 `SourceDocument` without mutating the input, fabricating provenance/model
 * metadata, or permitting development-mock evidence into canonical AI attribution.
 */
export function normalizeHybridDocument(
  input: NormalizeHybridPdfDocumentInput,
): NormalizedHybridPdfDocumentResult {
  const parsedNative = SourceDocumentSchema.safeParse(input.nativeDocument);
  if (!parsedNative.success) {
    throw new VisualNormalizationError(
      "INVALID_NATIVE_DOCUMENT",
      "Native SourceDocument failed canonical SourceDocumentSchema validation before hybrid normalization.",
      { cause: parsedNative.error },
    );
  }
  const nativeDocument = parsedNative.data;
  if (nativeDocument.ingestion === undefined) {
    throw new VisualNormalizationError(
      "INVALID_NATIVE_DOCUMENT",
      "Hybrid normalization requires a SourceDocument with canonical ingestion metadata.",
    );
  }
  if (!UuidV4Schema.safeParse(input.jobId).success) {
    throw new VisualNormalizationError(
      "IDENTITY_MISMATCH",
      "Hybrid normalization jobId must be a valid UUID v4.",
    );
  }

  const nativeIngestion = nativeDocument.ingestion;
  const unresolvedById = new Map<string, UnresolvedSourceVisual>();
  for (const unresolved of nativeIngestion.unresolvedVisuals) {
    unresolvedById.set(normalizeUuid(unresolved.id), unresolved);
  }
  const assetById = new Map<string, SourceVisualAsset>();
  for (const asset of nativeIngestion.visualAssets) {
    assetById.set(normalizeUuid(asset.id), asset);
  }

  // Track all existing entity UUIDs so newly minted AI segment IDs remain strictly disjoint.
  const usedIds = new Set<string>([normalizeUuid(nativeDocument.id)]);
  for (const seg of nativeDocument.segments) {
    usedIds.add(normalizeUuid(seg.id));
  }
  for (const asset of nativeIngestion.visualAssets) {
    usedIds.add(normalizeUuid(asset.id));
  }
  for (const aux of nativeIngestion.auxiliaryContent) {
    usedIds.add(normalizeUuid(aux.id));
  }
  for (const unresolved of nativeIngestion.unresolvedVisuals) {
    usedIds.add(normalizeUuid(unresolved.id));
  }

  // Validate all target results upfront and ensure no duplicate entries per unresolved visual.
  const resultByUnresolvedKey = new Map<
    string,
    {
      readonly result: HybridVisualTargetResult;
      readonly unresolved: UnresolvedSourceVisual;
      readonly asset?: SourceVisualAsset;
      readonly aiProvenance?: SourceAiExtractionProvenance;
    }
  >();

  for (const result of input.targetResults) {
    const key = normalizeUuid(result.target.unresolvedVisualId);
    if (resultByUnresolvedKey.has(key)) {
      throw new VisualNormalizationError(
        "DUPLICATE_TARGET_RESULT",
        `Duplicate hybrid target result received for unresolvedVisualId "${result.target.unresolvedVisualId}".`,
      );
    }
    const validated = validateTargetAgreement(
      result,
      input.jobId,
      nativeDocument,
      unresolvedById,
      assetById,
    );
    resultByUnresolvedKey.set(key, {
      result,
      unresolved: validated.unresolved,
      asset: validated.asset,
      aiProvenance: validated.aiProvenance,
    });
  }

  // Identify which native warnings were originally referenced by native unresolvedVisuals vs native segment evidence.
  const nativeEvidenceReferencedWarnings = new Set<number>();
  for (const ev of nativeIngestion.segmentEvidence) {
    for (const loss of ev.extractionLosses ?? []) {
      nativeEvidenceReferencedWarnings.add(loss.warningIndex);
    }
  }
  const nativeUnresolvedReferencedWarnings = new Set<number>();
  for (const unresolved of nativeIngestion.unresolvedVisuals) {
    nativeUnresolvedReferencedWarnings.add(unresolved.warningIndex);
  }

  const newWarnings: ExtractionWarning[] = [];
  const addNewWarning = (warning: ExtractionWarning): PendingWarningRef => {
    const entry = warning;
    newWarnings.push(entry);
    return { kind: "new", warning: entry };
  };

  const nativeTextById = new Map(
    nativeDocument.segments.map((segment) => [normalizeUuid(segment.id), segment.text]),
  );
  const pendingAiSegmentsByPosition = new Map<number, PendingAiSegment[]>();
  const addPendingAiSegment = (seg: PendingAiSegment): void => {
    const list = pendingAiSegmentsByPosition.get(seg.position);
    if (list) {
      list.push(seg);
    } else {
      pendingAiSegmentsByPosition.set(seg.position, [seg]);
    }
  };

  const pendingUnresolved: Array<{
    readonly unresolved: Omit<UnresolvedSourceVisual, "warningIndex">;
    readonly warningRef: PendingWarningRef;
  }> = [];
  const retainedExistingWarningIndices = new Set<number>();
  const resolvedUnresolvedIds: string[] = [];
  const retainedUnresolvedIds: string[] = [];
  const handwriting: SourceAuxiliaryContent[] = [];
  const readings = new Map<number | string, VisualReading[]>();
  let suppressedDuplicateTextCount = 0;

  // Compute surviving native PDF text lines per page up front (excluding text that
  // will be omitted by marked scan/mixed handwriting cleanup) so duplicate suppression
  // never drops AI recovery against native OCR lines that are about to be removed.
  const pdfLayers = new Map(input.pdfPages?.map((page) => [page.pageNumber, page.textLayer]));
  const handwritingTextsByPdfPage = new Map<number, string[]>();
  for (const nativeUnresolved of nativeIngestion.unresolvedVisuals) {
    const entry = resultByUnresolvedKey.get(normalizeUuid(nativeUnresolved.id));
    if (
      !entry ||
      entry.result.kind !== "observation" ||
      entry.unresolved.provenance.kind !== "pdf"
    ) {
      continue;
    }
    const text = entry.result.observation.handwrittenText.filter((line) => line.trim()).join("\n");
    if (!text) continue;
    const page = entry.unresolved.provenance.pageNumber;
    const notes = handwritingTextsByPdfPage.get(page) ?? [];
    notes.push(text);
    handwritingTextsByPdfPage.set(page, notes);
  }
  const survivingNativePdfTextByPage = new Map<number, AlignableNativeLine[]>();
  {
    const rawNativeByPage = new Map<
      number,
      { id: number; text: string; bounds?: SourceNormalizedBoundingBox }[]
    >();
    nativeIngestion.segmentEvidence.forEach((item, index) => {
      if (item.origin !== "native" || item.kind !== "text" || item.provenance.kind !== "pdf") {
        return;
      }
      const page = item.provenance.pageNumber;
      const list = rawNativeByPage.get(page) ?? [];
      list.push({
        id: index,
        text: nativeDocument.segments[index]!.text,
        bounds: item.provenance.bounds,
      });
      rawNativeByPage.set(page, list);
    });
    for (const [page, entries] of rawNativeByPage) {
      const notes = handwritingTextsByPdfPage.get(page);
      const layer = pdfLayers.get(page);
      if (notes && layer === "scan") {
        continue;
      }
      if (notes && layer !== "digital") {
        const filter = handwritingFilter(notes);
        const parts = entries.map((e) => e.text.split(/\r?\n/));
        const keep = filter.keepLines(parts.flat());
        let offset = 0;
        const surviving: AlignableNativeLine[] = [];
        entries.forEach((e, i) => {
          const lines = parts[i]!;
          const kept = lines.filter(() => keep[offset++]);
          const joined = kept.length === lines.length ? e.text : kept.join("\n");
          if (joined.trim()) {
            surviving.push({ id: e.id, text: normalizeForComparison(joined), bounds: e.bounds });
          }
        });
        survivingNativePdfTextByPage.set(page, surviving);
        continue;
      }
      survivingNativePdfTextByPage.set(
        page,
        entries
          .filter((e) => e.text.trim().length > 0)
          .map((e) => ({ id: e.id, text: normalizeForComparison(e.text), bounds: e.bounds })),
      );
    }
  }

  // Process native unresolved visuals in their exact deterministic canonical order.
  for (const nativeUnresolved of nativeIngestion.unresolvedVisuals) {
    const key = normalizeUuid(nativeUnresolved.id);
    const entry = resultByUnresolvedKey.get(key);

    if (!entry) {
      retainedExistingWarningIndices.add(nativeUnresolved.warningIndex);
      pendingUnresolved.push({
        unresolved: {
          id: nativeUnresolved.id,
          reasonCode: nativeUnresolved.reasonCode,
          explanation: nativeUnresolved.explanation,
          provenance: nativeUnresolved.provenance,
          ...(nativeUnresolved.visualAssetIds !== undefined
            ? { visualAssetIds: nativeUnresolved.visualAssetIds }
            : {}),
          ...(nativeUnresolved.limitations !== undefined
            ? { limitations: nativeUnresolved.limitations }
            : {}),
        },
        warningRef: { kind: "existing", existingIndex: nativeUnresolved.warningIndex },
      });
      retainedUnresolvedIds.push(nativeUnresolved.id);
      continue;
    }

    const location = entry.unresolved.provenance;
    const position = evidencePosition(location) ?? Number.MAX_SAFE_INTEGER;
    const locator = evidenceLocator(location);
    const locationLabel = evidenceLocationLabel(location);

    if (entry.result.kind === "unresolved") {
      const warningCode = warningCodeForUnresolvedReason(entry.result.reasonCode);
      const mergedLimitations = deduplicateNonEmptyStrings([
        ...(nativeUnresolved.limitations ?? []),
        ...(entry.result.limitations ?? []),
      ]);
      const warningRef = addNewWarning({
        code: warningCode,
        message: `${locationLabel}: ${entry.result.explanation}`,
        ...(locator !== undefined ? { locator } : {}),
      });
      const retainedAssetIds =
        nativeUnresolved.visualAssetIds ?? (entry.asset ? [entry.asset.id] : undefined);
      pendingUnresolved.push({
        unresolved: {
          id: nativeUnresolved.id,
          reasonCode: entry.result.reasonCode,
          explanation: entry.result.explanation,
          provenance: nativeUnresolved.provenance,
          ...(retainedAssetIds !== undefined && retainedAssetIds.length > 0
            ? { visualAssetIds: retainedAssetIds }
            : {}),
          ...(mergedLimitations.length > 0 ? { limitations: mergedLimitations } : {}),
        },
        warningRef,
      });
      retainedUnresolvedIds.push(nativeUnresolved.id);
      continue;
    }

    // Validated non-mock AI observation for this target.
    const raw = entry.result.observation;
    const handwrittenText = raw.handwrittenText.filter((line) => line.trim()).join("\n");
    const extractionWarnings = entry.result.extractionWarnings ?? [];
    const { observation, warnings, limitation } = handwrittenText
      ? excludeHandwriting(raw, extractionWarnings)
      : { observation: raw, warnings: extractionWarnings, limitation: undefined };
    const aiProvenance = entry.aiProvenance!;
    const targetProvenance = entry.result.target.expectedProvenance;
    const visualAssetIds: [string] = [entry.asset!.id];

    const providerLimitations = deduplicateNonEmptyStrings([
      ...observation.extractionLimitations,
      ...warnings,
    ]);
    const providerUnreadable = deduplicateNonEmptyStrings(observation.unreadableOrUncertain);
    if (handwrittenText) {
      handwriting.push({
        id: mintDisjointUuid(usedIds),
        kind: "handwriting",
        text: handwrittenText,
        ...(limitation ? { limitations: [limitation] } : {}),
        origin: "ai",
        aiProvenance,
        provenance: targetProvenance,
        visualAssetIds,
      });
    }
    // Blank entries carry no text. Drop them once so every later step shares the same indices.
    const recoveredEntries = observation.newlyRecoveredText.filter(
      (line) => line.trim().length > 0,
    );
    const interpretation =
      observation.optionalInterpretation !== null &&
      observation.optionalInterpretation.trim().length > 0
        ? { summary: observation.optionalInterpretation.trim() }
        : undefined;

    let interpretationAttached = false;
    const claimInterpretation = () => {
      if (interpretation === undefined || interpretationAttached) {
        return undefined;
      }
      interpretationAttached = true;
      return interpretation;
    };

    const targetPendingSegments: PendingAiSegment[] = [];
    const officeLimitations =
      location.kind === "pdf"
        ? []
        : [EMBEDDED_IMAGE_LIMITATION, ...(nativeUnresolved.limitations ?? [])];
    const targetLimitations: string[] = [...providerLimitations, ...officeLimitations];
    const authoritativeEvidence =
      location.kind === "pdf"
        ? []
        : nativeIngestion.segmentEvidence.filter(
            (item) => item.origin === "native" && sameOfficeOccurrence(item.provenance, location),
          );
    const structuredEchoSet = new Set<string>();
    const structuredEchoTables: (readonly (readonly string[])[])[] = [];
    let targetHasUnreadable = providerUnreadable.length > 0;
    let targetHasMissing = false;
    let targetHasUnsupportedOrInvalid = false;

    let sharedUnreadableWarningRef: PendingWarningRef | undefined;
    const ensureUnreadableWarningRef = (message: string): PendingWarningRef => {
      if (sharedUnreadableWarningRef === undefined) {
        sharedUnreadableWarningRef = addNewWarning({
          code: "UNREADABLE_CONTENT",
          message,
          ...(locator !== undefined ? { locator } : {}),
        });
      }
      return sharedUnreadableWarningRef;
    };

    let sharedOmittedWarningRef: PendingWarningRef | undefined;
    const ensureOmittedWarningRef = (message: string): PendingWarningRef => {
      if (sharedOmittedWarningRef === undefined) {
        sharedOmittedWarningRef = addNewWarning({
          code: "OMITTED_VISUAL_CONTENT",
          message,
          ...(locator !== undefined ? { locator } : {}),
        });
      }
      return sharedOmittedWarningRef;
    };

    // 1. Tables
    const regionClassificationUncertainty: SourceEvidenceUncertainty | undefined =
      observation.contentClassification === "uncertain"
        ? {
            level: "medium",
            notes: [
              "Visual extraction provider classified this region as uncertain; inspect visual evidence carefully.",
            ],
          }
        : undefined;

    for (const rawTable of observation.tables) {
      const normalizedTable = normalizeExtractedTable(rawTable);
      if (normalizedTable.hasUnreadableCells) {
        targetHasUnreadable = true;
      }
      if (normalizedTable.hasMissingCells) {
        targetHasMissing = true;
      }
      if (!normalizedTable.table) {
        targetHasUnsupportedOrInvalid = true;
        targetLimitations.push(...normalizedTable.limitations);
        continue;
      }
      for (const echo of normalizedTable.structuredEchoStrings) {
        structuredEchoSet.add(echo);
      }
      // A table withheld in favour of native evidence below must not hide recovered text.
      if (!authoritativeEvidence.some((item) => item.kind === "table"))
        structuredEchoTables.push(normalizedTable.structuredEchoRows);

      const tableLosses: PendingExtractionLoss[] = [];
      if (normalizedTable.hasUnreadableCells) {
        const ref = ensureUnreadableWarningRef(
          `${locationLabel}: Visually recovered table contains unreadable cell(s) at ${normalizedTable.unreadableCoords.join(", ")}.`,
        );
        tableLosses.push({
          reason: "unreadable-content",
          explanation: `Table cell(s) ${normalizedTable.unreadableCoords.join(", ")} could not be read reliably from the visual asset.`,
          warningRef: ref,
        });
      }
      if (normalizedTable.hasMissingCells) {
        const ref = ensureOmittedWarningRef(
          `${locationLabel}: Visually recovered table reported missing cell(s) at ${normalizedTable.missingCoords.join(", ")}.`,
        );
        tableLosses.push({
          reason: "omitted-content",
          explanation: `Table cell(s) ${normalizedTable.missingCoords.join(", ")} were reported as missing rather than intentionally blank.`,
          warningRef: ref,
        });
      }

      const tableLimitations = deduplicateNonEmptyStrings([
        ...normalizedTable.limitations,
        ...providerLimitations,
      ]);
      const tableInterpretation = claimInterpretation();
      const tableData = normalizedTable.table;

      targetPendingSegments.push({
        position,
        locator,
        kind: "table",
        buildEvidence: (segmentId, resolveWarningIndex) => ({
          segmentId,
          kind: "table",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(regionClassificationUncertainty !== undefined
            ? { uncertainty: regionClassificationUncertainty }
            : {}),
          ...(tableLimitations.length > 0 ? { limitations: tableLimitations } : {}),
          ...(tableLosses.length > 0
            ? {
                extractionLosses: tableLosses.map((loss) => ({
                  reason: loss.reason,
                  explanation: loss.explanation,
                  warningIndex: resolveWarningIndex(loss.warningRef),
                })),
              }
            : {}),
          ...(tableInterpretation !== undefined ? { interpretation: tableInterpretation } : {}),
          table: tableData,
        }),
      });
    }

    // 2. Mathematical expressions
    for (const rawExpr of observation.mathematicalExpressions) {
      const normalizedEq = normalizeEquation(rawExpr);
      if (normalizedEq.hadValidationFailure) {
        targetHasUnsupportedOrInvalid = true;
        targetLimitations.push(...normalizedEq.limitations);
      }
      if (!normalizedEq.equation) {
        continue;
      }
      for (const echo of normalizedEq.structuredEchoStrings) {
        structuredEchoSet.add(echo);
      }

      const eqLimitations = deduplicateNonEmptyStrings([
        ...normalizedEq.limitations,
        ...providerLimitations,
      ]);
      const eqInterpretation = claimInterpretation();
      const eqData = normalizedEq.equation;
      const eqUncertainty = normalizedEq.uncertainty ?? regionClassificationUncertainty;

      targetPendingSegments.push({
        position,
        locator,
        kind: "equation",
        buildEvidence: (segmentId) => ({
          segmentId,
          kind: "equation",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(eqUncertainty !== undefined ? { uncertainty: eqUncertainty } : {}),
          ...(eqLimitations.length > 0 ? { limitations: eqLimitations } : {}),
          ...(eqInterpretation !== undefined ? { interpretation: eqInterpretation } : {}),
          equation: eqData,
        }),
      });
    }

    // 3. Figures and diagrams
    const normalizedFigure = normalizeFigure(observation, providerUnreadable);
    if (normalizedFigure.hasUnsupportedSemantics) {
      targetHasUnsupportedOrInvalid = true;
      targetLimitations.push(...normalizedFigure.limitations);
    }
    if (normalizedFigure.figure) {
      for (const echo of normalizedFigure.structuredEchoStrings) {
        structuredEchoSet.add(echo);
      }
      const figureLosses: PendingExtractionLoss[] = [];
      if (normalizedFigure.hasUnreadableElements) {
        const ref = ensureUnreadableWarningRef(
          `${locationLabel}: Visually recovered figure contains unreadable or uncertain visual elements.`,
        );
        figureLosses.push({
          reason: "unreadable-content",
          explanation: `Unreadable or uncertain visual elements reported in figure: ${providerUnreadable.join("; ")}`,
          warningRef: ref,
        });
      }
      const figLimitations = deduplicateNonEmptyStrings([
        ...normalizedFigure.limitations,
        ...providerLimitations,
      ]);
      const figInterpretation = claimInterpretation();
      const figData = normalizedFigure.figure;

      targetPendingSegments.push({
        position,
        locator,
        kind: "figure",
        buildEvidence: (segmentId, resolveWarningIndex) => ({
          segmentId,
          kind: "figure",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(regionClassificationUncertainty !== undefined
            ? { uncertainty: regionClassificationUncertainty }
            : {}),
          ...(figLimitations.length > 0 ? { limitations: figLimitations } : {}),
          ...(figureLosses.length > 0
            ? {
                extractionLosses: figureLosses.map((loss) => ({
                  reason: loss.reason,
                  explanation: loss.explanation,
                  warningIndex: resolveWarningIndex(loss.warningRef),
                })),
              }
            : {}),
          ...(figInterpretation !== undefined ? { interpretation: figInterpretation } : {}),
          figure: figData,
        }),
      });
    }

    // 4. Charts
    for (const rawChart of observation.chartObservations) {
      const normalizedChart = normalizeChart(rawChart);
      if (normalizedChart.hasUnsupportedSemantics) {
        targetHasUnsupportedOrInvalid = true;
        targetLimitations.push(...normalizedChart.limitations);
      }
      if (!normalizedChart.chart) {
        continue;
      }
      for (const echo of normalizedChart.structuredEchoStrings) {
        structuredEchoSet.add(echo);
      }

      const chartLimitations = deduplicateNonEmptyStrings([
        ...normalizedChart.limitations,
        ...providerLimitations,
      ]);
      const chartInterpretation = claimInterpretation();
      const chartData = normalizedChart.chart;
      const chartUncertainty = normalizedChart.uncertainty ?? regionClassificationUncertainty;

      targetPendingSegments.push({
        position,
        locator,
        kind: "chart",
        buildEvidence: (segmentId) => ({
          segmentId,
          kind: "chart",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(chartUncertainty !== undefined ? { uncertainty: chartUncertainty } : {}),
          ...(chartLimitations.length > 0 ? { limitations: chartLimitations } : {}),
          ...(chartInterpretation !== undefined ? { interpretation: chartInterpretation } : {}),
          chart: chartData,
        }),
      });
    }

    // Equal single lines can be distinct marks or choices (OBS-P044-014). Suppress:
    // 1. Single echoes already represented by structured or same-occurrence Office evidence.
    // 2. Lines echoing a validated structured table from this same image. Each row accounts for one
    //    echo, whether it was read whole, cell by cell or joined with the next row, so an extra
    //    printed copy stays. A row with one populated cell, such as a continuation row, only counts
    //    next to other echoed rows or when its text is long enough not to be a mark or a choice.
    // 3. Multi-line / split-boundary runs (wrapped native paragraphs or cell-split native table
    //    rows) matching surviving overlapping native PDF lines in the same column one-to-one.
    const authoritativeText = new Set(
      authoritativeEvidence
        .filter((item) => item.kind === "text")
        .map((item) =>
          normalizeForComparison(nativeTextById.get(normalizeUuid(item.segmentId)) ?? ""),
        ),
    );
    const structuredRows = structuredEchoTables.flatMap((rows) => [...rows, []]);
    const structuredRowLines = tableLines(structuredRows.map((cells) => cells.join(" ")));
    const overlappingNative =
      location.kind === "pdf"
        ? (survivingNativePdfTextByPage.get(location.pageNumber) ?? []).filter((line) =>
            overlaps(line.bounds, location.bounds),
          )
        : [];
    const wholeRows = new Set(
      structuredRows.flatMap((cells, index) => (cells.length >= 2 ? [index] : [])),
    );
    const readingLines = splitAtEchoedLines(recoveredEntries, [
      { lines: structuredRowLines, wholeRows },
      { lines: overlappingNative, wholeRows: new Set() },
    ]);
    const readingSuppressedIndices = new Set<number>();
    const group = location.kind === "pdf" ? location.pageNumber : entry.asset!.id;
    const groupReadings = readings.get(group) ?? [];
    groupReadings.push({
      assetId: entry.asset!.id,
      bounds: location.kind === "pdf" ? location.bounds : undefined,
      lines: readingLines,
      suppressedIndices: readingSuppressedIndices,
    });
    readings.set(group, groupReadings);
    const normalizedLines = readingLines.map(normalizeForComparison);
    const occurrences = new Map<string, number>();
    for (const text of normalizedLines) occurrences.set(text, (occurrences.get(text) ?? 0) + 1);
    const suppressLines = (start: number, length: number) => {
      for (let k = 0; k < length; k += 1) readingSuppressedIndices.add(start + k);
    };

    // Text whose one echo is already spent on structured evidence.
    const spentTexts: string[] = [];
    normalizedLines.forEach((text, index) => {
      if (occurrences.get(text) !== 1) return;
      if (!authoritativeText.has(text) && !structuredEchoSet.has(text)) return;
      suppressLines(index, 1);
      spentTexts.push(text, "");
    });

    const unsuppressedLines = () =>
      normalizedLines.map((text, index) => (readingSuppressedIndices.has(index) ? "" : text));
    const suppressTableEchoes = (
      lines: readonly AlignableNativeLine[],
      whole: ReadonlySet<number>,
    ) => {
      const echoed = new Set<number>();
      for (const run of contiguousRuns(alignLines(lines, unsuppressedLines()))) {
        const matched = lines.slice(run.nativeStart, run.nativeStart + run.nativeLen);
        if (
          !matched.some(({ id }) => whole.has(id)) &&
          !isSubstantive(matched.map(({ text }) => text).join(" "))
        )
          continue;
        for (const { id } of matched) echoed.add(id);
        suppressLines(run.readingStart, run.readingLen);
      }
      return echoed;
    };
    const echoedRows = suppressTableEchoes(structuredRowLines, wholeRows);
    // A table read column by column matches no whole row, but its long cells still match alone.
    const cellLines = tableLines(
      structuredRows.flatMap((cells, index) => (echoedRows.has(index) ? [] : [...cells, ""])),
    );
    const echoedCells = suppressTableEchoes(cellLines, new Set());
    spentTexts.push(
      ...structuredRows.flatMap((cells, index) => (echoedRows.has(index) ? [...cells, ""] : [])),
      ...cellLines.flatMap(({ id, text }) => (echoedCells.has(id) ? [text, ""] : [])),
    );

    if (overlappingNative.length > 0 && normalizedLines.length > 0) {
      // Printed lines of an echoed row stand for the copy that was just removed. They must not
      // remove another one, so match them by cell first and leave them out below.
      const spentNative = new Set(
        alignLines(overlappingNative, spentTexts).flatMap((block) =>
          Array.from({ length: block.nativeLen }, (_, k) => block.nativeStart + k),
        ),
      );
      const blocks = alignLines(
        overlappingNative.map((line, index) =>
          spentNative.has(index) ? { ...line, text: "" } : line,
        ),
        unsuppressedLines(),
      );
      // Source understanding later hides any reading line that equals a native line (ignoring
      // case). Such a leftover line already accounts for its native copy, so a split or joined
      // reading of the same copy is a second occurrence and must stay.
      const leftover = new Map<string, number>();
      const aligned = new Set(
        blocks.flatMap((block) =>
          Array.from({ length: block.readingLen }, (_, k) => block.readingStart + k),
        ),
      );
      normalizedLines.forEach((text, index) => {
        if (aligned.has(index) || readingSuppressedIndices.has(index)) return;
        const key = text.toLowerCase();
        leftover.set(key, (leftover.get(key) ?? 0) + 1);
      });
      for (const block of blocks) {
        if (isExactLine(block)) continue;
        const keys = overlappingNative
          .slice(block.nativeStart, block.nativeStart + block.nativeLen)
          .map((line) => line.text.toLowerCase());
        const needed = (key: string) => keys.filter((other) => other === key).length;
        if (keys.every((key) => (leftover.get(key) ?? 0) >= needed(key))) {
          for (const key of keys) leftover.set(key, leftover.get(key)! - 1);
          continue;
        }
        suppressLines(block.readingStart, block.readingLen);
      }
    }

    const targetSuppressedCount = readingSuppressedIndices.size;
    suppressedDuplicateTextCount += targetSuppressedCount;
    const keptRecoveredTexts = readingLines.filter(
      (_, index) => !readingSuppressedIndices.has(index),
    );

    for (let idx = 0; idx < keptRecoveredTexts.length; idx += 1) {
      const recoveredText = keptRecoveredTexts[idx]!;
      const textLosses: PendingExtractionLoss[] = [];
      // If provider reported unreadable entries and no figure captured them yet, attach the loss
      // to the first recovered text segment when no structured segment captured them.
      if (
        idx === 0 &&
        providerUnreadable.length > 0 &&
        !normalizedFigure.figure &&
        targetPendingSegments.length === 0
      ) {
        const ref = ensureUnreadableWarningRef(
          `${locationLabel}: Visual recovery reported unreadable or uncertain content.`,
        );
        textLosses.push({
          reason: "unreadable-content",
          explanation: `Unreadable or uncertain visual elements reported: ${providerUnreadable.join("; ")}`,
          warningRef: ref,
        });
      }

      const textUncertainty: SourceEvidenceUncertainty | undefined =
        observation.contentClassification === "uncertain"
          ? {
              level: "medium",
              notes: [
                "Visual extraction provider classified this region as uncertain; inspect visual evidence carefully.",
              ],
            }
          : undefined;
      const textLimitations = deduplicateNonEmptyStrings(providerLimitations);
      const textInterpretation = claimInterpretation();

      targetPendingSegments.push({
        position,
        locator,
        kind: "text",
        buildEvidence: (segmentId, resolveWarningIndex) => ({
          segmentId,
          kind: "text",
          origin: "ai",
          aiProvenance,
          provenance: targetProvenance,
          visualAssetIds,
          ...(textUncertainty !== undefined ? { uncertainty: textUncertainty } : {}),
          ...(textLimitations.length > 0 ? { limitations: textLimitations } : {}),
          ...(textLosses.length > 0
            ? {
                extractionLosses: textLosses.map((loss) => ({
                  reason: loss.reason,
                  explanation: loss.explanation,
                  warningIndex: resolveWarningIndex(loss.warningRef),
                })),
              }
            : {}),
          ...(textInterpretation !== undefined ? { interpretation: textInterpretation } : {}),
          recoveredText,
        }),
      });
    }

    // If provider reported unreadableOrUncertain and structured segments exist (without a figure
    // already carrying the unreadable loss), attach an unreadable-content loss to the primary
    // structured segment so segment-level and document-level accounting stay aligned.
    if (
      providerUnreadable.length > 0 &&
      !normalizedFigure.figure &&
      targetPendingSegments.length > 0 &&
      targetPendingSegments[0]!.kind !== "text"
    ) {
      const firstSeg = targetPendingSegments[0]!;
      const ref = ensureUnreadableWarningRef(
        `${locationLabel}: Visual recovery reported unreadable or uncertain visual elements.`,
      );
      targetPendingSegments[0] = {
        ...firstSeg,
        buildEvidence: (segmentId, resolveWarningIndex) => {
          const base = firstSeg.buildEvidence(segmentId, resolveWarningIndex);
          const existingLosses = base.extractionLosses ?? [];
          if (existingLosses.some((loss) => loss.reason === "unreadable-content")) {
            return base;
          }
          return {
            ...base,
            extractionLosses: [
              ...existingLosses,
              {
                reason: "unreadable-content",
                explanation: `Unreadable or uncertain visual elements reported: ${providerUnreadable.join("; ")}`,
                warningIndex: resolveWarningIndex(ref),
              },
            ],
          };
        },
      };
    }

    const promotable = targetPendingSegments.filter((seg) => {
      if (seg.kind === "text" || !authoritativeEvidence.some((item) => item.kind === seg.kind)) {
        return true;
      }
      targetHasUnsupportedOrInvalid = true;
      targetLimitations.push(
        "A visual observation was withheld because native evidence already describes the same source occurrence.",
      );
      return false;
    });
    for (const seg of promotable) {
      if (officeLimitations.length === 0) {
        addPendingAiSegment(seg);
      } else {
        addPendingAiSegment({
          ...seg,
          buildEvidence: (segmentId, resolveWarningIndex) => {
            const evidence = seg.buildEvidence(segmentId, resolveWarningIndex);
            return {
              ...evidence,
              limitations: deduplicateNonEmptyStrings([
                ...(evidence.limitations ?? []),
                ...officeLimitations,
              ]),
            };
          },
        });
      }
    }

    const dedupedTargetLimitations = deduplicateNonEmptyStrings([
      ...targetLimitations,
      ...providerUnreadable.map((item) => `Unreadable or uncertain: ${item}`),
    ]);

    const resolvedCleanly =
      promotable.length > 0 &&
      !targetHasUnreadable &&
      !targetHasMissing &&
      !targetHasUnsupportedOrInvalid;

    if (resolvedCleanly) {
      resolvedUnresolvedIds.push(nativeUnresolved.id);
    } else {
      let reasonCode: UnresolvedSourceVisualReasonCode;
      let explanation: string;
      let warningRef: PendingWarningRef;

      if (targetHasUnreadable) {
        reasonCode = "UNREADABLE_SOURCE";
        explanation = "Some details could not be read with confidence.";
        warningRef = ensureUnreadableWarningRef(`${locationLabel}: ${explanation}`);
      } else if (targetHasMissing) {
        reasonCode = "OTHER_LIMITATION";
        explanation = "Some table entries are missing.";
        warningRef = ensureOmittedWarningRef(`${locationLabel}: ${explanation}`);
      } else if (targetHasUnsupportedOrInvalid) {
        reasonCode = "UNSUPPORTED_VISUAL_STRUCTURE";
        explanation = "Some of the layout or math could not be saved accurately.";
        warningRef = ensureOmittedWarningRef(`${locationLabel}: ${explanation}`);
      } else {
        reasonCode = "OTHER_LIMITATION";
        const decoration =
          aiProvenance.promptVersion === COMPATIBLE_PROMPT_VERSION_V2 &&
          observation.extractionLimitations.length === 1 &&
          observation.extractionLimitations[0] === DECORATION_ONLY;
        explanation = decoration
          ? NO_READING_NEEDED_PREFIX + " " + DECORATION_ONLY
          : handwrittenText
            ? NO_READING_NEEDED_PREFIX + " This image holds only handwriting."
            : (authoritativeText.size > 0 || targetSuppressedCount > 0) && readingLines.length > 0
              ? NO_READING_NEEDED_PREFIX + " This image repeats text already available here."
              : "The image was checked but yielded no readable content.";
        warningRef = addNewWarning({
          code: "OTHER_LIMITATION",
          message: `${locationLabel}: ${explanation}`,
          ...(locator !== undefined ? { locator } : {}),
        });
      }
      if (promotable.length) explanation = PARTIALLY_READ_PREFIX + " " + explanation;
      pendingUnresolved.push({
        unresolved: {
          id: nativeUnresolved.id,
          reasonCode,
          explanation,
          provenance: nativeUnresolved.provenance,
          visualAssetIds: nativeUnresolved.visualAssetIds ?? visualAssetIds,
          ...(dedupedTargetLimitations.length > 0 ? { limitations: dedupedTargetLimitations } : {}),
        },
        warningRef,
      });
      retainedUnresolvedIds.push(nativeUnresolved.id);
    }
  }

  // Decide once per page after all crops, retries and failures have settled.
  const layers = new Map(input.pdfPages?.map((page) => [page.pageNumber, page.textLayer]));
  const marked = new Map<number, SourceAuxiliaryContent[]>();
  for (const note of handwriting) {
    if (note.provenance.kind !== "pdf") continue;
    const page = note.provenance.pageNumber;
    const notes = marked.get(page) ?? [];
    notes.push(note);
    marked.set(page, notes);
  }
  const nativeByPage = new Map<number, SourceSegment[]>();
  nativeIngestion.segmentEvidence.forEach((item, i) => {
    const p = item.provenance;
    if (p.kind !== "pdf" || item.kind !== "text" || !marked.has(p.pageNumber)) return;
    const lines = nativeByPage.get(p.pageNumber) ?? [];
    lines.push(nativeDocument.segments[i]!);
    nativeByPage.set(p.pageNumber, lines);
  });
  const omittedSegments = new Set<string>();
  for (const [page, notes] of marked) {
    const layer = layers.get(page);
    const segments = nativeByPage.get(page) ?? [];
    // A visible OCR overlay can look digital. Always compare the native lines,
    // even when the layer determines whether to keep or discard them all.
    const filter = handwritingFilter(notes.map((note) => note.text));
    const parts = segments.map((segment) => segment.text.split(/\r?\n/));
    const keep = filter.keepLines(parts.flat());
    if (filter.limitation || layer === "mixed" || (!layer && segments.length)) {
      for (const note of notes)
        note.limitations = [...new Set([...(note.limitations ?? []), HANDWRITING_OVERLAP])];
    }
    if (layer === "digital" || !segments.length) continue;
    if (layer === "scan") {
      for (const segment of segments) omittedSegments.add(normalizeUuid(segment.id));
      if (
        pendingUnresolved.some(
          ({ unresolved: u }) =>
            u.provenance.kind === "pdf" &&
            u.provenance.pageNumber === page &&
            !u.explanation.startsWith(NO_READING_NEEDED_PREFIX),
        )
      )
        addNewWarning({
          code: "UNREADABLE_CONTENT",
          message: SCAN_INCOMPLETE,
          locator: { kind: "pdf-page", pageNumber: page },
        });
      continue;
    }
    // Mixed layers can include both real print and OCR. Preserve the IDs of surviving lines.
    let offset = 0;
    segments.forEach((segment, i) => {
      const lines = parts[i]!;
      const kept = lines.filter(() => keep[offset++]);
      if (kept.length === lines.length) return;
      if (kept.join("").trim()) segment.text = kept.join("\n");
      else omittedSegments.add(normalizeUuid(segment.id));
    });
  }

  // Assemble deterministic final warnings and build exact oldIndex/newRef -> finalIndex mappings.
  const finalWarnings: ExtractionWarning[] = [];
  const existingWarningIndexMap = new Map<number, number>();
  const newWarningIndexMap = new Map<ExtractionWarning, number>();

  const totalFinalSegmentsExpected =
    nativeDocument.segments.length -
    omittedSegments.size +
    [...pendingAiSegmentsByPosition.values()].reduce((sum, list) => sum + list.length, 0);

  for (let oldIdx = 0; oldIdx < nativeDocument.warnings.length; oldIdx += 1) {
    const warning = nativeDocument.warnings[oldIdx]!;
    if (warning.code === "NO_USABLE_TEXT" && totalFinalSegmentsExpected > 0) {
      continue;
    }

    const usedByNativeEvidence = nativeEvidenceReferencedWarnings.has(oldIdx);
    const usedByRetainedUnresolved = retainedExistingWarningIndices.has(oldIdx);
    const wasExclusivelyNativeUnresolved =
      nativeUnresolvedReferencedWarnings.has(oldIdx) && !usedByNativeEvidence;

    if (wasExclusivelyNativeUnresolved && !usedByRetainedUnresolved) {
      continue;
    }

    existingWarningIndexMap.set(oldIdx, finalWarnings.length);
    finalWarnings.push(warning);
  }

  for (const warning of newWarnings) {
    if (!newWarningIndexMap.has(warning)) {
      newWarningIndexMap.set(warning, finalWarnings.length);
      finalWarnings.push(warning);
    }
  }

  const resolveWarningIndex = (ref: PendingWarningRef): number => {
    if (ref.kind === "existing") {
      const mapped = existingWarningIndexMap.get(ref.existingIndex!);
      if (mapped === undefined) {
        throw new VisualNormalizationError(
          "CANONICAL_DOCUMENT_INVALID",
          `Failed to remap existing warningIndex ${String(ref.existingIndex)}.`,
        );
      }
      return mapped;
    }
    const mapped = newWarningIndexMap.get(ref.warning!);
    if (mapped === undefined) {
      throw new VisualNormalizationError(
        "CANONICAL_DOCUMENT_INVALID",
        "Failed to resolve newly created warning index during normalization.",
      );
    }
    return mapped;
  };

  // Remap warning indices on surviving native evidence.
  const remappedNativePairs: Array<{
    readonly position: number | undefined;
    readonly segment: SourceSegment;
    readonly evidence: SourceSegmentEvidence;
  }> = [];

  for (let i = 0; i < nativeDocument.segments.length; i += 1) {
    const seg = nativeDocument.segments[i]!;
    if (omittedSegments.has(normalizeUuid(seg.id))) continue;
    const ev = nativeIngestion.segmentEvidence[i]!;
    const remappedEvidence: SourceSegmentEvidence =
      ev.extractionLosses !== undefined
        ? {
            ...ev,
            extractionLosses: ev.extractionLosses.map((loss) => ({
              ...loss,
              warningIndex: resolveWarningIndex({
                kind: "existing",
                existingIndex: loss.warningIndex,
              }),
            })),
          }
        : ev;

    remappedNativePairs.push({
      position: evidencePosition(ev.provenance),
      segment: seg,
      evidence: remappedEvidence,
    });
  }

  // Merge recovered evidence by PDF page, PPTX slide, or DOCX
  // structural order. Unpositioned Office evidence follows positioned content.
  const finalSegments: SourceSegment[] = [];
  const finalSegmentEvidence: SourceSegmentEvidence[] = [];

  const emittedPositions = new Set<number>();

  const flushAiSegmentsAtPosition = (position: number): void => {
    if (emittedPositions.has(position)) {
      return;
    }
    emittedPositions.add(position);
    const pendingAtPosition = pendingAiSegmentsByPosition.get(position);
    if (!pendingAtPosition || pendingAtPosition.length === 0) {
      return;
    }
    for (const pending of pendingAtPosition) {
      const segmentId = mintDisjointUuid(usedIds);
      const rawEvidence = pending.buildEvidence(segmentId, resolveWarningIndex);
      const validatedEvidence = SourceSegmentEvidenceSchema.parse(rawEvidence);
      const projectedText = projectSourceSegmentText(validatedEvidence);
      finalSegments.push({
        id: segmentId,
        text: projectedText,
        ...(pending.locator !== undefined ? { locator: pending.locator } : {}),
      });
      finalSegmentEvidence.push(validatedEvidence);
    }
  };

  const pendingPositions = [...pendingAiSegmentsByPosition.keys()].sort((a, b) => a - b);
  let nextPendingIndex = 0;

  for (let i = 0; i < remappedNativePairs.length; i += 1) {
    const current = remappedNativePairs[i]!;
    const currentPosition = current.position;

    // Emit any AI-only scanned pages that precede this native page.
    if (currentPosition !== undefined) {
      while (
        nextPendingIndex < pendingPositions.length &&
        pendingPositions[nextPendingIndex]! < currentPosition
      ) {
        flushAiSegmentsAtPosition(pendingPositions[nextPendingIndex]!);
        nextPendingIndex += 1;
      }
    }

    finalSegments.push(current.segment);
    finalSegmentEvidence.push(current.evidence);

    const nextPosition = remappedNativePairs[i + 1]?.position;
    if (currentPosition !== undefined && nextPosition !== currentPosition) {
      flushAiSegmentsAtPosition(currentPosition);
    }
  }

  while (nextPendingIndex < pendingPositions.length) {
    flushAiSegmentsAtPosition(pendingPositions[nextPendingIndex]!);
    nextPendingIndex += 1;
  }

  const indicesByGroup = new Map<number | string, number[]>();
  finalSegmentEvidence.forEach((item, index) => {
    const group =
      item.provenance.kind === "pdf" ? item.provenance.pageNumber : item.visualAssetIds?.[0];
    if (!group) return;
    const indices = indicesByGroup.get(group) ?? [];
    indices.push(index);
    indicesByGroup.set(group, indices);
  });
  const body =
    nativeDocument.format === "pdf" && readings.size
      ? bodySegmentIds(nativeDocument)
      : new Set<string>();
  const orderWarningsByPage = new Map<number, number[]>();
  finalWarnings.forEach(({ code, locator }, index) => {
    if (code !== "LAYOUT_UNCERTAIN" || locator?.kind !== "pdf-page") return;
    const onPage = orderWarningsByPage.get(locator.pageNumber) ?? [];
    onPage.push(index);
    orderWarningsByPage.set(locator.pageNumber, onPage);
  });
  const referencedWarnings = new Set([
    ...finalSegmentEvidence.flatMap((item) =>
      (item.extractionLosses ?? []).map((loss) => loss.warningIndex),
    ),
    ...pendingUnresolved.map((item) => resolveWarningIndex(item.warningRef)),
  ]);
  const printedLines = (page: number) =>
    nativeIngestion.segmentEvidence.flatMap(({ kind, provenance }, id): AlignableNativeLine[] =>
      kind === "text" && provenance.kind === "pdf" && provenance.pageNumber === page
        ? [{ id, text: nativeDocument.segments[id]!.text, bounds: provenance.bounds }]
        : [],
    );
  const isKeptBody = ({ id }: AlignableNativeLine) => {
    const segmentId = nativeDocument.segments[id]!.id;
    return body.has(segmentId) && !omittedSegments.has(normalizeUuid(segmentId));
  };
  // Retired warning -> the warning that replaces it, if any.
  const retiredWarnings = new Map<number, number | undefined>();
  const settledNotes = new Map<number, Set<string>>();
  for (const [group, indices] of indicesByGroup) {
    const pageReadings = readings.get(group) ?? [];
    const order = applyReadingOrder(
      finalSegments,
      finalSegmentEvidence,
      indices,
      pageReadings,
      body,
    );
    if (typeof group !== "number") continue;
    const onPage = orderWarningsByPage.get(group) ?? [];
    if (order === "uncertain") {
      const warning: ExtractionWarning = {
        code: "LAYOUT_UNCERTAIN",
        message: READING_ORDER,
        locator: { kind: "pdf-page", pageNumber: group },
      };
      // One warning per page. It takes the place of the native one so its references stay valid.
      const [kept, ...rest] = onPage;
      if (kept === undefined) finalWarnings.push(warning);
      else finalWarnings[kept] = warning;
      for (const index of rest) retiredWarnings.set(index, kept);
    } else if (
      onPage.length > 0 &&
      pageReadings.length > 0 &&
      (order === "repaired" || readingSettlesOrder(printedLines(group), isKeptBody, pageReadings))
    ) {
      for (const index of onPage) {
        // A warning that explains a recorded loss is about more than the order of the page.
        if (referencedWarnings.has(index)) continue;
        retiredWarnings.set(index, undefined);
        const notes = settledNotes.get(group) ?? new Set<string>();
        notes.add(finalWarnings[index]!.message);
        settledNotes.set(group, notes);
      }
    }
  }
  // A page read as handwriting alone keeps no text, so it has no order left to doubt.
  for (const [page, onPage] of orderWarningsByPage) {
    if (!readings.has(page) || indicesByGroup.has(page)) continue;
    for (const index of onPage)
      if (!referencedWarnings.has(index)) retiredWarnings.set(index, undefined);
  }

  const reconciledWarnings: ExtractionWarning[] = [];
  const reconciledIndices = new Map<number, number>();
  finalWarnings.forEach((warning, index) => {
    if (retiredWarnings.has(index)) return;
    reconciledIndices.set(index, reconciledWarnings.length);
    reconciledWarnings.push(warning);
  });
  const reconcileWarningIndex = (index: number): number => {
    const reconciled = reconciledIndices.get(retiredWarnings.get(index) ?? index);
    if (reconciled === undefined) {
      throw new VisualNormalizationError(
        "CANONICAL_DOCUMENT_INVALID",
        `Failed to remap warningIndex ${String(index)} after reconciling page order warnings.`,
      );
    }
    return reconciled;
  };
  finalSegmentEvidence.forEach((item, index) => {
    const { extractionLosses, uncertainty, ...rest } = item;
    const settled =
      item.origin === "native" && item.provenance.kind === "pdf"
        ? settledNotes.get(item.provenance.pageNumber)
        : undefined;
    const notes = uncertainty?.notes?.filter((note) => !settled?.has(note));
    const settledUncertainty = uncertainty?.notes?.length && !notes?.length;
    finalSegmentEvidence[index] = {
      ...rest,
      ...(uncertainty && !settledUncertainty
        ? { uncertainty: { ...uncertainty, ...(notes ? { notes } : {}) } }
        : {}),
      ...(extractionLosses
        ? {
            extractionLosses: extractionLosses.map((loss) => ({
              ...loss,
              warningIndex: reconcileWarningIndex(loss.warningIndex),
            })),
          }
        : {}),
    } as SourceSegmentEvidence;
  });
  const emittedAiSegmentIds = finalSegmentEvidence
    .filter((item) => item.origin === "ai")
    .map((item) => item.segmentId);

  const finalUnresolvedVisuals: UnresolvedSourceVisual[] = pendingUnresolved.map((item) => ({
    ...item.unresolved,
    warningIndex: reconcileWarningIndex(resolveWarningIndex(item.warningRef)),
  }));

  const hasAnyExtractionLoss = finalSegmentEvidence.some(
    (ev) => (ev.extractionLosses?.length ?? 0) > 0,
  );

  let finalStatus: ExtractionStatus;
  if (finalSegments.length === 0) {
    if (!reconciledWarnings.some((w) => w.code === "NO_USABLE_TEXT")) {
      reconciledWarnings.push({
        code: "NO_USABLE_TEXT",
        message:
          finalUnresolvedVisuals.length > 0
            ? `No usable text or visual evidence was recovered; ${finalUnresolvedVisuals.length} visual target(s) remain unresolved.`
            : "Processed document contains no usable text or visual evidence.",
      });
    }
    finalStatus = "unusable";
  } else if (
    reconciledWarnings.length > 0 ||
    finalUnresolvedVisuals.length > 0 ||
    hasAnyExtractionLoss
  ) {
    finalStatus = "partial";
  } else {
    finalStatus = "ready";
  }

  const candidateDocument: SourceDocument = {
    id: nativeDocument.id,
    fileName: nativeDocument.fileName,
    format: nativeDocument.format,
    status: finalStatus,
    segments: finalSegments,
    warnings: reconciledWarnings,
    ingestion: {
      version: SOURCE_INGESTION_SCHEMA_VERSION,
      segmentEvidence: finalSegmentEvidence,
      visualAssets: nativeIngestion.visualAssets,
      auxiliaryContent: [...nativeIngestion.auxiliaryContent, ...handwriting],
      unresolvedVisuals: finalUnresolvedVisuals,
    },
  };

  const validated = SourceDocumentSchema.safeParse(candidateDocument);
  if (!validated.success) {
    const issueSummary = validated.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new VisualNormalizationError(
      "CANONICAL_DOCUMENT_INVALID",
      `Normalized hybrid SourceDocument failed canonical validation: ${issueSummary}`,
      { cause: validated.error },
    );
  }

  return {
    document: validated.data,
    resolvedUnresolvedIds,
    retainedUnresolvedIds,
    emittedAiSegmentIds,
    suppressedDuplicateTextCount,
  };
}

/** Existing caller alias. */
export const normalizeHybridPdfDocument = normalizeHybridDocument;
