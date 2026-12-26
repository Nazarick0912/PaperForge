import { isDeepStrictEqual } from "node:util";
import {
  SourceReferenceListSchema,
  type ExamBlueprintExtractionIssue,
  type ExtractionWarning,
  type SourceDocument,
  type SourceReference,
  type SourceSegment,
  type SourceTable,
} from "@paperforge/shared";
import { position as placeOf, units } from "../documents/understanding/readiness.js";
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
/** Wider table caps for compatible models; Gemini pilot defaults remain unchanged. */
export const MAX_WIDE_SUPPLEMENTAL_TABLE_ROWS = 200;
export const MAX_WIDE_SUPPLEMENTAL_TABLE_CELLS = 1_000;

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

const warningNotes: Record<ExtractionWarning["code"], (where: string) => string> = {
  LAYOUT_UNCERTAIN: (where) =>
    `The text may be out of order${where}. Check that each question has its own wording and marks.`,
  OMITTED_VISUAL_CONTENT: (where) =>
    `Some pictures or shaded areas were not read${where}. Check them for questions and marks.`,
  UNREADABLE_CONTENT: (where) =>
    `Some text could not be read${where}. Check it against the original paper.`,
  NO_USABLE_TEXT: (where) => `No readable text was found${where}. Check the original paper.`,
  PROVENANCE_UNAVAILABLE: (where) =>
    `The exact position of some text is not known${where}. Its wording was still read.`,
  OTHER_LIMITATION: (where) =>
    `Some content may not have been read in full${where}. Check it against the original paper.`,
};
const tableNote = (where: string) =>
  `Some table content may not have been read in full${where}. Check it against the original paper.`;
const unclearTextNote = (where: string) =>
  `Some text may be missing or wrong${where}. Check it against the original paper.`;
const smallDoubtNote = (where: string) => `Small details may be missing or uncertain${where}.`;

/** The extractor's own code and message are for developers, so lecturers and models get this. */
export function warningNote({ code, message }: ExtractionWarning) {
  return /\btables?\b/i.test(message) ? tableNote : warningNotes[code];
}

function describePlaces(format: SourceDocument["format"], places: ReadonlySet<number>) {
  if (!places.size) return "";
  const runs: [first: number, last: number][] = [];
  for (const place of [...places].sort((a, b) => a - b)) {
    const run = runs.at(-1);
    if (run && place === run[1] + 1) run[1] = place;
    else runs.push([place, place]);
  }
  const listed = runs.map(([first, last]) => (first === last ? `${first}` : `${first}–${last}`));
  return (
    (format === "docx" ? " at " : " on ") +
    units[format] +
    (places.size > 1 ? "s " : " ") +
    new Intl.ListFormat("en").format(listed)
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

/** Tells the reviewer what was left out of the reading, one issue per kind of evidence. */
export function omissionIssues(
  documentId: string,
  omissions: StructuralEvidence["omissions"],
): ExamBlueprintExtractionIssue[] {
  const counts = new Map<string, number>();
  for (const { origin, kind } of omissions) {
    const key = origin + " " + kind;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts, ([key, count]) => {
    const blocking = /text|table/.test(key);
    return {
      code: blocking ? "UNREADABLE_STRUCTURE" : "OTHER_EXTRACTION_ISSUE",
      severity: blocking ? "blocking" : "warning",
      message: "Excluded " + count + " " + key + " evidence entries. Review the original source.",
      sourceReference: { documentId },
    };
  });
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
  const maxSupplementalTableRows = wideSupplementalEvidence
    ? MAX_WIDE_SUPPLEMENTAL_TABLE_ROWS
    : MAX_SUPPLEMENTAL_TABLE_ROWS;
  const maxSupplementalTableCells = wideSupplementalEvidence
    ? MAX_WIDE_SUPPLEMENTAL_TABLE_CELLS
    : MAX_SUPPLEMENTAL_TABLE_CELLS;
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
  // Several warnings or segments often share one cause. Give it one note that lists every place.
  // Required checks stay apart from optional ones, so neither hides where the other applies.
  interface Limitation {
    places: Set<number>;
    segmentIds: Set<string>;
  }
  type Note = (where: string) => string;
  const required = new Map<Note, Limitation>();
  const optional = new Map<Note, Limitation>();
  function limit(note: Note, blocking: boolean, place?: number, segmentId?: string) {
    const limitations = blocking ? required : optional;
    const limitation = limitations.get(note) ?? { places: new Set(), segmentIds: new Set() };
    if (place !== undefined) limitation.places.add(place);
    if (segmentId !== undefined) limitation.segmentIds.add(segmentId);
    limitations.set(note, limitation);
  }
  for (const warning of source.warnings) {
    const structural =
      warning.code === "NO_USABLE_TEXT" ||
      warning.code === "LAYOUT_UNCERTAIN" ||
      structuralContent.test(warning.message) ||
      (!visualOnly(warning.message) &&
        (warning.code === "UNREADABLE_CONTENT" || loss.test(warning.message)));
    limit(warningNote(warning), structural, placeOf(warning.locator));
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
          evidence.table.rowCount <= maxSupplementalTableRows &&
          evidence.table.columnCount <= MAX_SUPPLEMENTAL_TABLE_COLUMNS &&
          evidence.table.cells.length <= maxSupplementalTableCells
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
      const place = placeOf(segment.locator ?? evidence.provenance);
      const notes = [...(evidence.uncertainty?.notes ?? []), ...(evidence.limitations ?? [])];
      const causes = notes.map((note) =>
        source.warnings.find(
          (warning) =>
            warning.message === note && (!warning.locator || placeOf(warning.locator) === place),
        ),
      );
      for (const { warningIndex } of evidence.extractionLosses ?? [])
        causes.push(source.warnings[warningIndex]);
      if (causes.length && causes.every((cause) => cause !== undefined)) {
        for (const cause of causes) limit(warningNote(cause), Boolean(blocking), place, segment.id);
      } else {
        limit(blocking ? unclearTextNote : smallDoubtNote, Boolean(blocking), place, segment.id);
      }
    }
    entries.push({ position, breakBefore, segment, evidence, rows });
  }
  for (const limitations of [required, optional])
    for (const [note, { places, segmentIds }] of limitations) {
      const checked = limitations === optional ? required.get(note)?.places : undefined;
      const left = new Set([...places].filter((place) => !checked?.has(place)));
      if (checked && !left.size) continue;
      const [segmentId] = segmentIds.size === 1 ? segmentIds : [];
      report(
        note(describePlaces(source.document.format, left)),
        limitations === required,
        segmentId,
      );
    }
  issues.push(...omissionIssues(documentId, omissions));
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
