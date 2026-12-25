import type {
  SourceDocument,
  SourceOverview,
  SourceSegmentEvidence,
  SourceSegmentEvidenceKind,
  SourceNormalizedBoundingBox,
} from "@paperforge/shared";
import { compactText } from "./compact.js";
import { DOCX_HEADING_SUFFIX } from "../source-markers.js";
import { pageOrSlideCount, position, readiness, units } from "./readiness.js";

type Section = SourceOverview["sections"][number];
export interface Passage {
  sectionIndex: number;
  text: string;
  kinds: SourceSegmentEvidenceKind[];
  origin: "native" | "ai" | "mixed";
  location?: Section["location"];
  segmentIds: string[];
}

interface Line {
  id: string;
  text: string;
  at?: number;
  evidence?: SourceSegmentEvidence;
  bounds?: SourceNormalizedBoundingBox;
  numericChoice?: boolean;
}

function singleSpaced(text: string) {
  return text.trim().replace(/\s+/gu, " ");
}

function normalized(text: string) {
  return singleSpaced(text).toLowerCase();
}

function repeatKey(text: string) {
  return normalized(text).replace(/\s*[•|–-]\s*\d+$/u, "");
}

type LineAt = (offset: number) => string | undefined;

/**
 * Counts how many lines from each start hold exactly the same words. A printed paragraph arrives
 * line by line, but an image reading returns it whole. A table row can arrive the other way round.
 */
export function matchingRun(a: LineAt, b: LineAt) {
  let i = 0;
  let j = 0;
  let left = a(i++);
  let right = b(j++);
  while (left && right && left !== right) {
    if (right.startsWith(left + " ")) {
      const next = a(i++);
      left = next && left + " " + next;
    } else if (left.startsWith(right + " ")) {
      const next = b(j++);
      right = next && right + " " + next;
    } else return;
  }
  return left && right ? ([i, j] as const) : undefined;
}

function repeatedReadings(lines: readonly Line[]) {
  const ids = new Set<string>();
  const text = lines.filter(({ evidence }) => evidence?.kind === "text");
  const native = text
    .filter(({ evidence }) => evidence?.origin === "native")
    .map((line) => singleSpaced(line.text));
  const readings = text
    .filter(({ evidence }) => evidence?.origin === "ai")
    .map(({ id, text, evidence }) => ({
      id,
      text: singleSpaced(text),
      assetId: evidence?.visualAssetIds?.[0],
    }));
  readings.forEach(({ assetId }, start) => {
    const read: LineAt = (offset) => {
      const line = readings[start + offset];
      return line?.assetId === assetId ? line?.text : undefined;
    };
    for (let i = 0; i < native.length; i++) {
      const run = matchingRun((offset) => native[i + offset], read);
      if (!run) continue;
      for (const { id } of readings.slice(start, start + run[1])) ids.add(id);
      break;
    }
  });
  return ids;
}

const byline = /^(?:prepared |written )?by\b/i;
const scannerWatermark = /^(?:scanned (?:with|by) )?(?:camscanner|adobe scan)$/i;
const pageNumber = /^(?:(page|slide)\s*)?([-–])?\s*(\d+)\s*([-–])?(?:\s*(?:of|\/)\s*\d+)?$/i;

function linesByLocation(document: SourceDocument, count: number) {
  const groups = new Map<number | undefined, Line[]>();
  const repeats = new Map<string, Set<number>>();
  document.segments.forEach((segment, index) => {
    const evidence = document.ingestion?.segmentEvidence[index];
    const provenance = evidence?.provenance;
    const at = position(segment.locator ?? provenance);
    const bounds = provenance && provenance.kind !== "docx" ? provenance.bounds : undefined;
    let numericChoice = false;
    let text = compactText(segment.text, evidence).trim();
    if (!evidence || evidence.kind === "text") {
      const parts = evidence?.origin === "ai" ? text.split("\n") : [text];
      const reading = parts.filter((part) => !scannerWatermark.test(part.trim()));
      text = reading
        .filter((part, lineIndex) => {
          if (document.format === "docx" || at === undefined) return true;
          if (lineIndex !== 0 && lineIndex !== reading.length - 1) return true;
          const value = part.trim();
          const label = pageNumber.exec(value);
          if (!label) return true;
          if (parts.length === 1) {
            if (evidence?.kind === "text" && !label[1]) {
              // A run of numeric choices can include the page number itself.
              numericChoice = [index - 1, index + 1].some((i) => {
                const other = document.ingestion?.segmentEvidence[i];
                return (
                  other?.kind === "text" &&
                  other.origin === evidence.origin &&
                  position(other.provenance) === at &&
                  other.visualAssetIds?.[0] === evidence.visualAssetIds?.[0] &&
                  /^[-+]?\d+(?:[.,/]\d+)?$/.test(
                    (other.recoveredText ?? document.segments[i]!.text).trim(),
                  )
                );
              });
              if (numericChoice) return true;
              if (
                [index - 1, index + 1].every((i) => {
                  const other = document.ingestion?.segmentEvidence[i];
                  return other?.origin === evidence.origin && position(other.provenance) === at;
                })
              )
                return true;
              if (!bounds)
                return Number(label[3]) !== at || Boolean(label[2]) !== Boolean(label[4]);
            }
            return bounds !== undefined && bounds.y0 <= 0.85 && Number(value) !== at;
          }
          const [, prefix, leadingDash, number, trailingDash] = label;
          if (prefix) return false;
          return Number(number) !== at || Boolean(leadingDash) !== Boolean(trailingDash);
        })
        .join("\n")
        .trim();
    }
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    if (
      (!evidence || evidence.kind === "text") &&
      document.format !== "docx" &&
      at !== undefined &&
      text.length < 180 &&
      (!bounds || bounds.y0 > 0.8 || bounds.y1 < 0.1 || byline.test(text))
    ) {
      const key = repeatKey(text);
      const pages = repeats.get(key) ?? new Set<number>();
      pages.add(at);
      repeats.set(key, pages);
    }
    // Word tables need not have a paragraph number. Keep them between their neighbours.
    const key = document.format === "docx" ? undefined : at;
    const group = groups.get(key) ?? [];
    group.push({ id: segment.id, text, at, evidence, bounds, numericChoice });
    groups.set(key, group);
  });
  for (const [at, group] of groups) {
    const native = new Set<string>();
    for (const line of group) {
      if (
        line.evidence?.origin === "native" &&
        line.evidence.kind === "text" &&
        line.at !== undefined
      ) {
        native.add(line.at + " " + normalized(line.text));
        for (const part of line.text.split("\n")) native.add(line.at + " " + normalized(part));
      }
    }
    const repeated = document.format === "pdf" ? repeatedReadings(group) : undefined;
    const kept = group.filter((line) => {
      const { evidence, bounds } = line;
      if (evidence && evidence.kind !== "text") return true;
      if (repeated?.has(line.id)) return false;
      if (evidence?.origin === "ai" && line.at !== undefined) {
        if (native.has(line.at + " " + normalized(line.text))) return false;
        line.text = line.text
          .split("\n")
          .filter((part) => !native.has(line.at + " " + normalized(part)))
          .join("\n")
          .trim();
        if (!/[\p{L}\p{N}]/u.test(line.text)) return false;
      }
      if (line.numericChoice) return true;
      const frequency = repeats.get(repeatKey(line.text))?.size ?? 0;
      if (frequency < 2 || frequency <= count / 2) return true;
      // Recurring headings can carry the topic across an entire deck.
      return (
        !byline.test(line.text) &&
        (bounds ? bounds.y0 < 0.8 && bounds.y1 >= 0.1 : group.length > 1 && group[0] === line)
      );
    });
    if (kept.length) groups.set(at, kept);
    else groups.delete(at);
  }
  return groups;
}

// Use the same page numbers, repeated margins and numeric choices for
// reading-order decisions as for search and generation.
export function bodySegmentIds(document: SourceDocument) {
  const groups = linesByLocation(document, pageOrSlideCount(document)?.count ?? 0);
  const ids = new Set<string>();
  for (const lines of groups.values()) for (const line of lines) ids.add(line.id);
  return ids;
}

const paperTitle =
  /^(?:(?:midterm|final)\s+)?(?:test|quiz|paper|exam(?:ination)?)\s+\d+\b|^exam(?:ination)?(?:\s+paper)?$|(?:^|\s)(?:final|midterm)\s+(?:exam(?:ination)?|paper|test)$/iu;
const paperHeading =
  /^(?:(?:part|section)\s+(?:[a-z]|[ivxlcdm]+|\d+)|question\s+\d+)(?:[.:()\s]|$)/i;

function recoveredPageTitle(lines: Line[], exam: boolean) {
  const opening = lines
    .filter(
      ({ evidence, bounds }) =>
        evidence?.kind === "text" && evidence.origin === "ai" && (!bounds || bounds.y0 <= 0.6),
    )
    .slice(0, 12)
    .flatMap(({ text }) => text.split("\n", 12))
    .slice(0, 12)
    .map((text) => text.trim());
  return opening.find(
    (text) =>
      text.length <= 110 &&
      /\p{L}{2}/u.test(text) &&
      (exam
        ? paperHeading.test(text)
        : !byline.test(text) &&
          !scannerWatermark.test(text) &&
          !pageNumber.test(text) &&
          !/^[•<>]|^[a-z\d]+[.)]\s|[.!?;=>]$|^[A-Z]{2,8}[ -]?\d{2,5}[A-Z]?$/iu.test(text)),
  );
}

function pageTitle(lines: Line[], format: SourceDocument["format"], exam: boolean) {
  const candidates = lines.filter(
    (l) => (!l.evidence || l.evidence.kind === "text") && l.evidence?.origin !== "ai",
  );
  if (format === "pdf" && !candidates.some(({ text }) => /\p{L}/u.test(text) && !byline.test(text)))
    return recoveredPageTitle(lines, exam);
  const first = candidates[0];
  if (!first) return;
  let title = first.text.split("\n")[0]!.trim();
  const bounds = first.bounds;
  if (!/\p{L}/u.test(title) || title.length > 110 || /^[•<>]|^[A-Za-z]\s+\d+$/u.test(title)) return;
  if (bounds) {
    const height = bounds.y1 - bounds.y0;
    if (
      bounds.y0 > 0.6 ||
      (format === "pdf" && (height < 0.045 || (height < 0.065 && bounds.y0 > 0.22)))
    )
      return;
    const next = candidates[1];
    if (format === "pdf") {
      title = title.split(/\s+•\s+/u)[0]!.replace(/^([\p{Lu} ]{7,}) (?:The|This) .+$/u, "$1");
      let previous = bounds;
      for (const line of candidates.slice(1, 4)) {
        const b = line.bounds;
        if (
          !b ||
          title.length + line.text.length > 105 ||
          Math.abs(b.y1 - b.y0 - height) > 0.004 ||
          (Math.abs(b.y0 - previous.y1) > 0.02 && Math.abs(b.y0 - previous.y0) > 0.005) ||
          /[.!?]$/.test(title)
        )
          break;
        title += " " + line.text;
        previous = b;
      }
    }
    if (
      format === "pdf" &&
      bounds.y0 > 0.35 &&
      height > 0.08 &&
      next?.bounds &&
      next.bounds.y0 > 0.55 &&
      next.bounds.y0 < 0.75 &&
      next.text.length < 85 &&
      next.bounds.y1 - next.bounds.y0 < height * 0.8
    )
      title = next.text;
  }
  return title.replace(/\s*\(?cont(?:inued|'?d)?\.?\)$/i, "").trim() || undefined;
}

function openingLines(lines: Line[]) {
  return lines
    .slice(0, 12)
    .filter(
      ({ evidence, bounds }) =>
        (!evidence || evidence.kind === "text") && (!bounds || bounds.y0 < 0.7),
    )
    .flatMap(({ text }) => text.split("\n", 12))
    .map((text) => text.trim())
    .filter((text) => text.length <= 150 && /\p{L}/u.test(text))
    .slice(0, 12);
}

function openingTitle(lines: Line[], section: Section, format: SourceDocument["format"]) {
  const opening = openingLines(lines.slice(0, section.segmentIds.length));
  const title = section.title || opening[0] || "";
  if (format === "pptx" || heading(lines[0]!)) return title;
  const banner =
    /\b(?:university|college|institute|faculty|school|department|semester|examination|session)\b/i;
  const paper = opening.find((text) => paperTitle.test(text));
  if (!paper && !banner.test(title) && title !== title.toUpperCase()) return title;
  const course = opening.find((text) =>
    /^[A-Z]{2,8}[ -]?\d{2,5}[A-Z]?(?:\s*[-:–—]\s*|\s+)\p{L}/u.test(text),
  );
  return course ?? paper ?? title;
}

function heading(line: Line) {
  const p = line.evidence?.provenance;
  if (p?.kind === "docx" && p.elementId?.endsWith(DOCX_HEADING_SUFFIX)) return line.text;
  if (line.evidence && (line.evidence.kind !== "text" || line.evidence.origin !== "native")) return;
  return line.text.length <= 100 &&
    /^(?:(?:chapter|section|part|question|unit|lesson|topic)\s+[\p{L}\d]+(?:[.:]|\s|$)|\d+(?:\.\d+)+\s+\p{Lu}|#{1,6}\s+)/iu.test(
      line.text,
    )
    ? line.text.replace(/^#+\s*/, "")
    : undefined;
}

function boundedTitle(title: string) {
  const limit = 120;
  if (title.length <= limit) return title;
  const prefix = title.slice(0, limit + 1);
  const wholeWords = prefix.replace(/\s+\S*$/u, "");
  return wholeWords.length < prefix.length
    ? wholeWords
    : title.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
}

const ignored = new Set(
  [
    "the and for this from that with are you your can have has was were will which what when where how into all not one each other using use used also any more its these they their there than about between following example page slide chapter cont http https www com",
    "a an of in on at to by is it or as be been being but if so then who why do does did had may must should would could we our he she his her them those through over under out up down such some both no nor only while without",
    "dan atau yang di ke dari daripada pada dalam dengan untuk kepada oleh bagi tentang antara ialah adalah ini itu juga tidak akan telah sebagai supaya jika apabila kerana tetapi serta seperti secara boleh lebih ada satu semua saya kita anda mereka ia sesuatu tersebut merupakan",
  ]
    .join(" ")
    .split(" "),
);

export function topicWords(text: string) {
  const words =
    text
      .slice(0, 2048)
      .toLowerCase()
      .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? [];
  return [...new Set(words.filter((word) => !ignored.has(word)))].slice(0, 32);
}

function terms(text: string, limit: number) {
  const counts = new Map<string, { term: string; count: number }>();
  for (const [term] of text.matchAll(/\p{L}[\p{L}\p{M}\d-]{1,39}/gu)) {
    const key = term.toLowerCase();
    if (ignored.has(key) || (term.length < 3 && /^[a-z]/.test(term))) continue;
    const entry = counts.get(key) ?? { term, count: 0 };
    entry.count++;
    counts.set(key, entry);
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map(({ term }) => term);
}

function* chunks(text: string) {
  while (text.length > 1500) {
    const end = text.lastIndexOf(" ", 1500);
    const split = end > 1000 ? end : /[\uD800-\uDBFF]/.test(text[1499]!) ? 1499 : 1500;
    yield text.slice(0, split);
    text = text.slice(split).trimStart();
  }
  if (text) yield text;
}

function extend(
  target: Pick<Passage, "location">,
  unit: NonNullable<Passage["location"]>["unit"],
  at?: number,
) {
  if (at === undefined) return;
  if (!target.location) target.location = { unit, from: at, to: at };
  else {
    target.location.from = Math.min(target.location.from, at);
    target.location.to = Math.max(target.location.to, at);
  }
}

export function buildSourceUnderstanding(document: SourceDocument) {
  const { format } = document;
  const summary = pageOrSlideCount(document);
  const groups = linesByLocation(document, summary?.count ?? 0);
  const passages: Passage[] = [];
  // Keep the exact chunk boundaries in memory for projecting a partial selection.
  const parts: { id: string; text: string; at?: number; origin: "native" | "ai" }[][] = [];
  const sections: Section[] = [];
  const usableVisualAssets = new Set<string>();
  let section: Section | undefined;
  let passage: Passage | undefined;
  const ordered = [...groups.values()];
  if (format !== "docx") ordered.sort((a, b) => (a[0]!.at ?? 0) - (b[0]!.at ?? 0));
  const exam =
    format === "pdf" && openingLines(ordered[0] ?? []).some((text) => paperTitle.test(text));
  for (const lines of ordered) {
    if (format !== "docx") passage = undefined;
    const title =
      format === "docx" ? undefined : pageTitle(lines, format, exam && lines !== ordered[0]);
    for (const line of lines) {
      const name = format === "docx" ? heading(line) : line === lines[0] ? title : undefined;
      if (!section || (name && normalized(name) !== normalized(section.title))) {
        section = { title: name ?? "", characterCount: 0, keyConcepts: [], segmentIds: [] };
        sections.push(section);
        passage = undefined;
      }
      section.segmentIds.push(line.id);
      extend(section, units[format], line.at);
      const kind = line.evidence?.kind ?? "text";
      const origin = line.evidence?.origin ?? "native";
      if (format === "docx" && line.evidence?.origin === "ai") {
        for (const id of line.evidence.visualAssetIds ?? [])
          usableVisualAssets.add(id.toLowerCase());
      }
      for (const text of chunks(line.text)) {
        if (
          !passage ||
          passage.segmentIds.length === 24 ||
          passage.text.length + text.length + 1 > 1500
        ) {
          passage = {
            sectionIndex: sections.length - 1,
            segmentIds: [],
            text: "",
            kinds: [],
            origin,
          };
          passages.push(passage);
          parts.push([]);
        }
        if (passage.origin !== origin) passage.origin = "mixed";
        if (!passage.kinds.includes(kind)) passage.kinds.push(kind);
        passage.segmentIds.push(line.id);
        parts[parts.length - 1]!.push({ id: line.id, text, at: line.at, origin });
        extend(passage, units[format], line.at);
        const addition = (passage.text ? "\n" : "") + text;
        passage.text += addition;
        section.characterCount += addition.length;
      }
    }
  }
  if (sections[0]) sections[0].title = openingTitle(ordered[0]!, sections[0], format);
  const sectionText = sections.map(() => [] as string[]);
  for (const p of passages) sectionText[p.sectionIndex]!.push(p.text);
  sections.forEach((s, i) => {
    s.keyConcepts = terms(sectionText[i]!.join("\n"), 5);
    s.title = boundedTitle(s.title || s.keyConcepts.slice(0, 3).join(", ") || "Overview");
  });
  const topics = terms(passages.map((p) => p.text).join("\n"), 10);
  const overview: SourceOverview = {
    origin: "structural",
    topics,
    sections,
    summary: sections.length
      ? sections
          .slice(0, 5)
          .map((s) => s.title)
          .join(" · ")
      : "No readable teaching material was found.",
  };
  return {
    passages,
    parts,
    overview,
    readiness: readiness(document, new Set(groups.keys()), usableVisualAssets),
    contentSummary:
      format === "docx" ? { unit: "section" as const, count: sections.length } : summary,
  };
}
