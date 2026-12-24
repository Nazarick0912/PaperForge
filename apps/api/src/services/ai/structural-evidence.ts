import { isDeepStrictEqual } from "node:util";
import {
  SourceReferenceListSchema,
  type ExamBlueprintExtractionIssue,
  type SourceReference,
  type SourceSegment,
  type SourceTable,
} from "@paperforge/shared";
import { ServiceError } from "../errors.js";
import {
  resolveSourceContext,
  type SelectedSourceSegmentEvidence,
  type SourceContext,
  type ResolvedSourceEntry,
} from "../source-context.js";
import type { InstructionalSourceReader } from "./evidence.js";

export const MAX_STRUCTURAL_TEXT = 24_000;
export const MAX_STRUCTURAL_ENTRIES = 10_000;
export const MAX_STRUCTURAL_BYTES = 4 * 1024 * 1024;
export const MAX_SUPPLEMENTAL_STRUCTURAL_ENTRIES = 64;
export const MAX_SUPPLEMENTAL_STRUCTURAL_TEXT = 12_000;
/** For OpenAI-compatible servers, whose AI-read text may fill the whole MAX_STRUCTURAL_TEXT. */
export const MAX_WIDE_SUPPLEMENTAL_STRUCTURAL_ENTRIES = 512;
export const MAX_SUPPLEMENTAL_TABLE_ROWS = 40;
export const MAX_SUPPLEMENTAL_TABLE_COLUMNS = 12;
export const MAX_SUPPLEMENTAL_TABLE_CELLS = 200;

/** Recursively freezes plain object/array trees so retained snapshots resist mutation. */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  if (value instanceof Map || value instanceof Set) {
    for (const item of value.values()) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return Object.freeze(value);
}

function unusable(message: string): never {
  throw new ServiceError("SOURCE_UNUSABLE", message);
}

type Row = { label: string; marks: string };
const structuralContent =
  /\b(?:marks?|questions?|instructions?|sections?|tables?|labels?|numbering|missing pages?|pages? (?:missing|lost))\b/i;
const loss =
  /\b(?:unreadable|unrecovered|unrecoverable|failed to recover|not (?:be )?(?:recovered|extracted|read)|lost|omitted|missing|incomplete|skipped|truncated)\b/i;

function visualOnly(message: string) {
  return (
    /\b(?:decorative|diagrams?|figures?|logos?|illustrations?|images?)\b/i.test(message) &&
    !structuralContent.test(message) &&
    !/\b(?:blocks?|paragraphs?|lines?|page content)\b/i.test(message)
  );
}

export interface StructuralEntry {
  position: number;
  breakBefore: boolean;
  segment: SourceSegment;
  evidence?: SelectedSourceSegmentEvidence;
  rows?: Row[];
}

export type SupplementalStructuralEntry =
  | {
      position: number;
      breakBefore: boolean;
      segmentId: string;
      kind: "recovered-text";
      origin: "ai";
      recoveredText: string;
      textUnits: number;
      provenance: SelectedSourceSegmentEvidence["provenance"];
      uncertainty?: SelectedSourceSegmentEvidence["uncertainty"];
      limitations?: SelectedSourceSegmentEvidence["limitations"];
      extractionLosses?: SelectedSourceSegmentEvidence["extractionLosses"];
    }
  | {
      position: number;
      breakBefore: boolean;
      segmentId: string;
      kind: "structured-table";
      origin: "native" | "ai";
      table: SourceTable;
      textUnits: number;
      provenance: SelectedSourceSegmentEvidence["provenance"];
      uncertainty?: SelectedSourceSegmentEvidence["uncertainty"];
      limitations?: SelectedSourceSegmentEvidence["limitations"];
      extractionLosses?: SelectedSourceSegmentEvidence["extractionLosses"];
    };

export interface StructuralEvidence {
  documentId: string;
  status: ResolvedSourceEntry["document"]["status"];
  warnings: ResolvedSourceEntry["warnings"];
  omissions: Array<
    Pick<SelectedSourceSegmentEvidence, "segmentId" | "kind" | "origin" | "provenance"> & {
      position: number;
    }
  >;
  entries: StructuralEntry[];
  textUnits: number;
  entryCount: number;
  issues: ExamBlueprintExtractionIssue[];
}

const issued = new WeakMap<
  SourceContext,
  {
    snapshot: SourceContext;
    prepared: StructuralEvidence;
    supplemental: SupplementalStructuralEntry[];
  }
>();

function measureTableTextUnits(table: SourceTable): number {
  let units = table.caption?.length ?? 0;
  for (const { content } of table.cells) {
    if (content.state === "text") units += content.text.length;
  }
  return units;
}

export function supplementalEntryMatchesExcerpt(
  entry: SupplementalStructuralEntry,
  excerpt: string,
): boolean {
  if (entry.kind === "recovered-text") {
    return entry.recoveredText.includes(excerpt);
  }
  return (
    (entry.table.caption?.includes(excerpt) ?? false) ||
    entry.table.cells.some(
      (cell) => cell.content.state === "text" && cell.content.text.includes(excerpt),
    )
  );
}

// Only a complete two-column register with explicit column meanings is admissible.
function readRegister(table: SourceTable): Row[] | undefined {
  if (table.columnCount !== 2 || table.rowCount < 2) return;
  const values: string[] = [];
  for (const cell of table.cells) {
    if (cell.rowSpan !== 1 || cell.columnSpan !== 1 || cell.content.state !== "text") return;
    values[(cell.row - 1) * 2 + cell.column - 1] = cell.content.text;
  }
  const question = values
    .slice(0, 2)
    .findIndex((value) => /^(?:question(?:\s+(?:number|no\.?))?|q)$/i.test(value.trim()));
  if (question < 0 || !/^marks?$/i.test(values[1 - question]!.trim())) return;
  const rows: Row[] = [];
  for (let i = 2; i < values.length; i += 2) {
    const label = values[i + question]!;
    const marks = values[i + 1 - question]!;
    if (
      !/^(?:(?:question|q)\s*)?\d{1,6}$/i.test(label.trim()) ||
      !/^[+-]?\d+(?:\.\d+)?$/.test(marks.trim())
    )
      return;
    rows.push({ label, marks });
  }
  return rows;
}

export function resolveStructuralContext(
  references: readonly SourceReference[],
  sources: InstructionalSourceReader,
  allowSupplementalOnly = false,
  wideSupplementalEvidence = false,
): SourceContext {
  const maxSupplementalEntries = wideSupplementalEvidence
    ? MAX_WIDE_SUPPLEMENTAL_STRUCTURAL_ENTRIES
    : MAX_SUPPLEMENTAL_STRUCTURAL_ENTRIES;
  const maxSupplementalText = wideSupplementalEvidence
    ? MAX_STRUCTURAL_TEXT
    : MAX_SUPPLEMENTAL_STRUCTURAL_TEXT;
  const parsed = SourceReferenceListSchema.safeParse(references);
  const reference = parsed.success ? parsed.data[0] : undefined;
  if (
    !parsed.success ||
    parsed.data.length !== 1 ||
    !reference ||
    reference.segmentId !== undefined
  ) {
    throw new ServiceError("INVALID_INPUT", "Select exactly one whole examination source.");
  }
  let saved;
  try {
    saved = sources.get(reference.documentId.toLowerCase());
  } catch (cause) {
    throw new ServiceError("INTERNAL_ERROR", "The examination source could not be loaded.", {
      cause,
    });
  }
  if (!saved) return unusable("The examination source is unavailable.");
  const document = saved.document;
  if (
    !Array.isArray(document?.segments) ||
    document.segments.length > MAX_STRUCTURAL_ENTRIES ||
    Buffer.byteLength(JSON.stringify(document)) > MAX_STRUCTURAL_BYTES
  ) {
    return unusable("The source exceeds the structural entry or snapshot size limit.");
  }
  const resolved = resolveSourceContext(parsed.data, [document]);
  if (!resolved.ok) return unusable("The examination source could not be resolved.");
  const source = resolved.context.sources[0]!;
  const documentId = source.document.id;
  const issues: ExamBlueprintExtractionIssue[] = [];
  const entries: StructuralEntry[] = [];
  const omissions: StructuralEvidence["omissions"] = [];
  const supplemental: SupplementalStructuralEntry[] = [];
  const omitted = new Map<string, number>();
  let textUnits = 0;
  let supplementalTextUnits = 0;
  let previousPage = 0;
  const report = (message: string, blocking: boolean, segmentId?: string) => {
    issues.push({
      code: blocking ? "UNREADABLE_STRUCTURE" : "OTHER_EXTRACTION_ISSUE",
      severity: blocking ? "blocking" : "warning",
      message,
      sourceReference: segmentId ? { documentId, segmentId } : { documentId },
    });
  };
  if (!source.structuredContext)
    report("Legacy text has no detailed extraction provenance.", false);
  for (const warning of source.warnings) {
    const location = warning.locator;
    const suffix =
      location?.kind === "pdf-page"
        ? " on page " + location.pageNumber
        : location?.kind === "pptx-slide"
          ? " on slide " + location.slideNumber
          : location
            ? " at paragraph " + location.paragraphNumber
            : "";
    const structural =
      warning.code === "NO_USABLE_TEXT" ||
      warning.code === "LAYOUT_UNCERTAIN" ||
      structuralContent.test(warning.message) ||
      (!visualOnly(warning.message) &&
        (warning.code === "UNREADABLE_CONTENT" || loss.test(warning.message)));
    report("Review source warning " + warning.code + suffix + ". " + warning.message, structural);
  }
  for (const [position, segment] of source.selectedSegments.entries()) {
    const evidence = source.structuredContext?.segmentEvidence[position];
    const page =
      segment.locator?.kind === "pdf-page"
        ? segment.locator.pageNumber
        : evidence?.provenance.kind === "pdf"
          ? evidence.provenance.pageNumber
          : undefined;
    const breakBefore = page !== undefined && (page > previousPage + 1 || page < previousPage);
    if (page !== undefined) {
      if (breakBefore) report("Review the page sequence at page " + page + ".", true);
      previousPage = page;
    }
    const rows =
      evidence?.kind === "table" && evidence.origin === "native"
        ? readRegister(evidence.table)
        : undefined;
    if (evidence && (evidence.origin !== "native" || (evidence.kind !== "text" && !rows))) {
      const { segmentId, kind, origin, provenance } = evidence;
      omissions.push({ position, segmentId, kind, origin, provenance });
      const key = evidence.origin + " " + evidence.kind;
      omitted.set(key, (omitted.get(key) ?? 0) + 1);
      if (supplemental.length < maxSupplementalEntries) {
        const sharedMeta = {
          ...(evidence.uncertainty !== undefined ? { uncertainty: evidence.uncertainty } : {}),
          ...(evidence.limitations !== undefined ? { limitations: evidence.limitations } : {}),
          ...(evidence.extractionLosses !== undefined
            ? { extractionLosses: evidence.extractionLosses }
            : {}),
        };
        if (
          evidence.kind === "text" &&
          evidence.origin === "ai" &&
          evidence.recoveredText !== undefined
        ) {
          const units = evidence.recoveredText.length;
          if (supplementalTextUnits + units <= maxSupplementalText) {
            supplementalTextUnits += units;
            supplemental.push({
              position,
              breakBefore,
              segmentId,
              kind: "recovered-text",
              origin: "ai",
              recoveredText: evidence.recoveredText,
              textUnits: units,
              provenance,
              ...sharedMeta,
            });
          }
        } else if (
          evidence.kind === "table" &&
          evidence.table.rowCount <= MAX_SUPPLEMENTAL_TABLE_ROWS &&
          evidence.table.columnCount <= MAX_SUPPLEMENTAL_TABLE_COLUMNS &&
          evidence.table.cells.length <= MAX_SUPPLEMENTAL_TABLE_CELLS
        ) {
          const units = measureTableTextUnits(evidence.table);
          if (supplementalTextUnits + units <= maxSupplementalText) {
            supplementalTextUnits += units;
            supplemental.push({
              position,
              breakBefore,
              segmentId,
              kind: "structured-table",
              origin: evidence.origin,
              table: evidence.table,
              textUnits: units,
              provenance,
              ...sharedMeta,
            });
          }
        }
      }
      continue;
    }
    if (evidence?.kind === "table") {
      textUnits += evidence.table.caption?.length ?? 0;
      for (const { content } of evidence.table.cells)
        if (content.state === "text") textUnits += content.text.length;
      if (evidence.table.caption)
        report("Review the table caption for additional instructions.", true, segment.id);
    } else textUnits += segment.text.length;
    if (textUnits > MAX_STRUCTURAL_TEXT)
      return unusable("Structural text exceeds 24,000 UTF-16 code units.");
    if (evidence?.uncertainty || evidence?.limitations || evidence?.extractionLosses) {
      const blocking =
        evidence.uncertainty?.level === "high" ||
        evidence.extractionLosses?.some(
          ({ reason, explanation }) => reason !== "provenance-loss" && !visualOnly(explanation),
        ) ||
        evidence.limitations?.some(
          (note) =>
            structuralContent.test(note) ||
            /order/i.test(note) ||
            (loss.test(note) && !visualOnly(note)),
        );
      report("Review extraction limitations on this segment.", Boolean(blocking), segment.id);
    }
    entries.push({ position, breakBefore, segment, evidence, rows });
  }
  for (const [key, count] of omitted) {
    report(
      "Excluded " + count + " " + key + " evidence entries. Review the original source.",
      /text|table/.test(key),
    );
  }
  if (!entries.length && !(allowSupplementalOnly && supplemental.length))
    return unusable("No supported native evidence in this examination source.");
  // Retain original selection separately from the filtered, adapter-visible passage set.
  const context: SourceContext = {
    ...resolved.context,
    sources: [
      {
        ...source,
        selectedSegments: entries.map((entry) => entry.segment),
        ...(source.structuredContext
          ? {
              structuredContext: {
                version: source.structuredContext.version,
                segmentEvidence: entries.map((entry) => entry.evidence!),
                visualAssets: [],
              },
            }
          : {}),
      },
    ],
  };
  const prepared = {
    documentId,
    status: source.document.status,
    warnings: source.warnings,
    omissions,
    entries,
    textUnits,
    entryCount: document.segments.length,
    issues,
  };
  if (Buffer.byteLength(JSON.stringify(prepared)) > MAX_STRUCTURAL_BYTES) {
    return unusable("Prepared structural metadata exceeds the size limit.");
  }
  issued.set(context, deepFreeze(structuredClone({ snapshot: context, prepared, supplemental })));
  return context;
}

export function prepareStructuralEvidence(context: SourceContext): StructuralEvidence {
  const record = issued.get(context);
  if (!record || !isDeepStrictEqual(record.snapshot, context)) {
    throw new ServiceError("INVALID_INPUT", "Use an intact persisted structural context.");
  }
  return structuredClone(record.prepared);
}

/**
 * Returns bounded, detached eligible supplemental evidence (AI-recovered text, native non-register
 * structured tables, and AI-recovered tables) captured privately during `resolveStructuralContext`.
 * Optional interpretations, visual descriptors, auxiliary content, and image bytes are excluded.
 */
export function prepareSupplementalStructuralEvidence(
  context: SourceContext,
): SupplementalStructuralEntry[] {
  const record = issued.get(context);
  if (!record || !isDeepStrictEqual(record.snapshot, context)) {
    throw new ServiceError("INVALID_INPUT", "Use an intact persisted structural context.");
  }
  return structuredClone(record.supplemental);
}
