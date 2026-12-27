import type {
  SourceContentSummary,
  SourceDetailedProvenance,
  SourceDocument,
  SourceLocator,
  SourceReadiness,
  UnresolvedSourceVisual,
} from "@paperforge/shared";
import {
  DOCX_CONTENT_OMITTED,
  HANDWRITING_OVERLAP,
  HANDWRITING_REMOVED,
  SCAN_INCOMPLETE,
  OLD_READING_ORDER,
  READING_ORDER,
  NO_READING_NEEDED_PREFIX,
  PARTIALLY_READ_PREFIX,
  TABLE_CONTENT_OMITTED,
  TABLE_NO_READABLE_CELLS,
  TABLE_TOO_DEEP,
  TABLE_VALIDATION_FAILED,
} from "../source-markers.js";
import { hasMaterialTextLoss } from "../visual-triage.js";

export const units = { pdf: "page", pptx: "slide", docx: "paragraph" } as const;

export function position(at?: SourceLocator | SourceDetailedProvenance) {
  if (!at) return undefined;
  if ("pageNumber" in at) return at.pageNumber;
  if ("slideNumber" in at) return at.slideNumber;
  return at.paragraphNumber;
}

export function pageOrSlideCount(document: SourceDocument): SourceContentSummary | undefined {
  if (document.format === "docx") return;
  let count = 0;
  function track(at?: SourceLocator | SourceDetailedProvenance) {
    count = Math.max(count, position(at) ?? 0);
  }
  for (const segment of document.segments) track(segment.locator);
  for (const warning of document.warnings) track(warning.locator);
  if (document.ingestion) {
    const { segmentEvidence, visualAssets, unresolvedVisuals, auxiliaryContent } =
      document.ingestion;
    for (const items of [segmentEvidence, visualAssets, unresolvedVisuals, auxiliaryContent]) {
      for (const { provenance } of items) track(provenance);
    }
  }
  return count ? { unit: units[document.format], count } : undefined;
}

const messages = {
  order: READING_ORDER,
  scan: SCAN_INCOMPLETE,
  unread: "Some pages could not be read.",
  visual: "Some images could not be fully read.",
  loss: "Some text could not be read.",
  tables: "Some tables could not be fully read.",
  legacyCells:
    "An older upload marked some cells as unreadable. They may contain only spaces. Upload again to check.",
  disabled: "Images were skipped in text-only mode.",
  partial: "Small details may be missing or uncertain.",
  handwriting: "Handwritten notes were found and left out.",
};
const notes = new Set<keyof typeof messages>([
  "disabled",
  "partial",
  "handwriting",
  "legacyCells",
  "order",
]);

function visualIssue(visual: UnresolvedSourceVisual, usable: boolean, documentHasContent: boolean) {
  const { reasonCode, explanation, limitations } = visual;
  if (reasonCode === "OTHER_LIMITATION" && explanation.startsWith(NO_READING_NEEDED_PREFIX)) return;
  if (
    limitations?.some(
      (item) => item === TABLE_NO_READABLE_CELLS || item === TABLE_VALIDATION_FAILED,
    )
  )
    return "tables";
  const disabled =
    reasonCode === "VISUAL_PROCESSING_DISABLED" ||
    reasonCode === "EXTERNAL_PROCESSING_UNAUTHORIZED";
  if (!usable) {
    if (visual.provenance.kind !== "docx") return "unread";
    return disabled && documentHasContent ? "disabled" : "visual";
  }
  if (explanation.startsWith(PARTIALLY_READ_PREFIX)) return "partial";
  if (reasonCode === "UNREADABLE_SOURCE" && explanation.startsWith("Detected corrupted/PUA glyphs"))
    return;
  return disabled ? "disabled" : "visual";
}

const damagedGlyph = /[\uFFFD\p{Co}]/u;
function comparableLine(text: string) {
  return Array.from(text.normalize("NFKC").replace(/\s+/gu, ""));
}

function matchesRecovery(line: string[], candidate: string[]) {
  const extra = candidate.length - line.length;
  if (extra < 0) return false;
  // A visual reading may join wrapped PDF lines. Require a readable anchor before
  // matching part of a longer line, so a lone symbol cannot match arbitrary text.
  const anchor = line.findIndex((char) => /[\p{L}\p{N}]/u.test(char));
  if (anchor === -1 || (extra > 0 && line.filter((char) => !damagedGlyph.test(char)).length < 12))
    return false;
  for (
    let i = candidate.indexOf(line[anchor]!, anchor);
    i !== -1 && i <= extra + anchor;
    i = candidate.indexOf(line[anchor]!, i + 1)
  ) {
    if (line.every((char, j) => damagedGlyph.test(char) || char === candidate[i - anchor + j]))
      return true;
  }
  return false;
}

function recoveredLines(document: SourceDocument) {
  const lines = new Map<number, string[][]>();
  for (const item of document.ingestion?.segmentEvidence ?? []) {
    if (
      item.origin !== "ai" ||
      item.provenance.kind !== "pdf" ||
      item.provenance.granularity !== "page"
    )
      continue;
    const value =
      item.kind === "text"
        ? item.recoveredText
        : item.kind === "equation"
          ? item.equation.displayText
          : undefined;
    for (const part of value?.split("\n") ?? []) {
      const line = comparableLine(part);
      if (!line.length || damagedGlyph.test(part)) continue;
      const key = item.provenance.pageNumber;
      const group = lines.get(key) ?? [];
      group.push(line);
      lines.set(key, group);
    }
  }
  return lines;
}

export function readiness(
  document: SourceDocument,
  usable: Set<number | undefined>,
  usableVisualAssets: ReadonlySet<string>,
): SourceReadiness {
  const unit = units[document.format];
  const issues = new Map<keyof typeof messages, Set<number>>();
  function add(code: keyof typeof messages, number?: number) {
    const locations = issues.get(code) ?? new Set<number>();
    if (number !== undefined) locations.add(number);
    issues.set(code, locations);
  }
  const text = new Map<number | undefined, { size: number; damaged: number }>();
  const recovered = recoveredLines(document);
  for (const [index, segment] of document.segments.entries()) {
    const evidence = document.ingestion?.segmentEvidence[index];
    if (evidence && (evidence.origin === "ai" || evidence.kind !== "text")) continue;
    const at = position(segment.locator ?? evidence?.provenance);
    const counts = text.get(at) ?? { size: 0, damaged: 0 };
    let damaged = 0;
    for (const char of segment.text) {
      if (!/\s/u.test(char)) counts.size++;
      if (damagedGlyph.test(char)) damaged++;
    }
    if (damaged && at !== undefined) {
      const line = comparableLine(segment.text);
      if (recovered.get(at)?.some((candidate) => matchesRecovery(line, candidate))) damaged = 0;
    }
    counts.damaged += damaged;
    text.set(at, counts);
  }
  for (const [number, { size, damaged }] of text) {
    if (hasMaterialTextLoss(damaged, size)) add("loss", number);
  }
  let lostTables = 0;
  let hasUnknownTableCount = false;
  for (const visual of document.ingestion?.unresolvedVisuals ?? []) {
    const at = position(visual.provenance);
    const hasContent =
      unit === "paragraph"
        ? (visual.visualAssetIds?.some((id) => usableVisualAssets.has(id.toLowerCase())) ?? false)
        : at === undefined || usable.has(at);
    const issue = visualIssue(visual, hasContent, usable.size > 0);
    if (issue === "tables") hasUnknownTableCount = true;
    if (issue) add(issue, at);
  }
  for (const evidence of document.ingestion?.segmentEvidence ?? []) {
    if (evidence.kind !== "table") continue;
    const losses = evidence.extractionLosses ?? [];
    const continuation = losses.some(
      (loss) =>
        (evidence.origin === "native" && loss.reason === "omitted-content") ||
        loss.explanation.startsWith("Content inside merged continuation cells"),
    );
    if (
      !continuation &&
      !evidence.table.cells.some(({ content }) => content.state === "unreadable")
    )
      continue;
    if (
      !continuation &&
      evidence.origin === "native" &&
      losses.some((loss) =>
        loss.explanation.endsWith(
          "unsupported content or significant whitespace alone; marked unreadable.",
        ),
      )
    ) {
      add("legacyCells", position(evidence.provenance));
      continue;
    }
    lostTables++;
    add("tables", position(evidence.provenance));
  }
  for (const { message, locator } of document.warnings) {
    if (message === READING_ORDER || message === OLD_READING_ORDER) add("order", position(locator));
    if (message === SCAN_INCOMPLETE) add("scan", position(locator));
    if (
      document.format === "docx" &&
      (message === DOCX_CONTENT_OMITTED ||
        message.startsWith("A native equation in unsupported paragraph markup was omitted"))
    )
      add("loss", position(locator));
    if (
      !message.endsWith(TABLE_CONTENT_OMITTED) &&
      !message.endsWith(TABLE_TOO_DEEP) &&
      !message.endsWith(
        "Unsupported cell content or significant whitespace alone was also omitted.",
      )
    )
      continue;
    lostTables++;
    add("tables", position(locator));
  }
  let ambiguousHandwriting = issues.has("scan");
  let removed = false;
  for (const { kind, provenance, limitations } of document.ingestion?.auxiliaryContent ?? []) {
    if (kind !== "handwriting") continue;
    removed ||= limitations?.includes(HANDWRITING_REMOVED) ?? false;
    ambiguousHandwriting ||= limitations?.includes(HANDWRITING_OVERLAP) ?? false;
    const at = position(provenance);
    if (at !== undefined && issues.get("partial")?.has(at)) ambiguousHandwriting = true;
    add("handwriting", at);
  }
  if (unit !== "paragraph") {
    for (const warning of document.warnings) {
      const at = position(warning.locator);
      if (warning.code === "UNREADABLE_CONTENT" && at !== undefined && !usable.has(at))
        add("unread", at);
    }
  }
  const reasons: SourceReadiness["reasons"] = [];
  for (const [code, locations] of issues) {
    const numbers = [...locations].sort((a, b) => a - b);
    let message = messages[code];
    if (code === "unread") {
      const noun = unit === "slide" ? "Slide" : "Page";
      const where =
        numbers.length > 6
          ? "Some " + unit + "s"
          : noun +
            (numbers.length === 1 ? " " : "s ") +
            new Intl.ListFormat("en").format(numbers.map(String));
      message = where + " could not be read.";
    }
    if (code === "tables" && !hasUnknownTableCount)
      message =
        lostTables + (lostTables === 1 ? " table" : " tables") + " could not be fully read.";
    const overlap = code === "handwriting" && (removed || ambiguousHandwriting);
    if (overlap) message = removed ? HANDWRITING_REMOVED : HANDWRITING_OVERLAP;
    reasons.push({
      code,
      severity: notes.has(code) && !overlap ? "note" : "gap",
      message,
      ...(numbers.length ? { location: { unit, numbers } } : {}),
    });
  }
  if (!usable.size) {
    if (!reasons.some((reason) => reason.severity === "gap"))
      reasons.unshift({
        code: "empty",
        severity: "gap",
        message: "No readable teaching material was found.",
      });
    return { state: "unusable", reasons };
  }
  return {
    state: reasons.some((reason) => reason.severity === "gap") ? "needs-check" : "ready",
    reasons,
  };
}
