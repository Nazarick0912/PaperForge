import type { SourceDocument } from "@paperforge/shared";

type Segment = SourceDocument["segments"][number];
export type PdfExcerpt = { segments: Segment[]; pageNumber?: number };

const pageLabel =
  /^(?:(?:page|halaman|muka surat)\s+\d+(?:\s+(?:of|daripada)\s+\d+)?|(?:…|\.{2,})\s*\d+\s*\/\s*[-–—]|[-–—]\s*\d+\s*[-–—])$/i;
const questionMarker =
  /^(?:(?:question|soalan|q)\s*(\d+)(?=\s|[.:(]|$)[.:]?|(\d+)(?:[.)](?=\s|$)|(?=\s*\([a-z]+\)(?=\s|$))))\s*/i;
const letteredPart = /^\(([a-z])\)(?=\s|$)/i;
const romanPart = /^[ivx]$/i;
const standaloneMarks =
  /^(?:\(|\[)?\s*\d+(?:\.\d+)?\s*(?:\/\s*\d+(?:\.\d+)?|marks?|markah|points?)\s*(?:\)|\])?$/i;
const endMarker = /^[-–—]\s*o{3,}\s*[-–—]$/i;
export const instructionsHeading =
  /^(?:(?:general |candidate )?instructions(?: to candidates)?|arahan(?: kepada calon)?)(?:\s*[:：].*)?$/i;
export const sectionHeading =
  /^(?:(?:section|bahagian)\s+[a-z0-9]+|marking scheme|answer key|suggested answers|skema jawapan)\s*:?$/i;
const administrativeLine =
  /^(?:(?:time allowed|candidate (?:name|number|no\.?)|angka giliran)\s*:|(?:answer all questions|jawab semua soalan|write your (?:name|candidate number)|do not open (?:this|the) (?:paper|question paper))\b)/i;

export function segmentLines(text: string) {
  return text
    .split(/\r\n?|\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

export function isAdministrativeLine(line: string) {
  return administrativeLine.test(line.replace(questionMarker, "").trim());
}

function questionStart(line: string) {
  const match = questionMarker.exec(line);
  const number = match?.[1] ?? match?.[2];
  return match && number !== undefined ? { number, body: line.slice(match[0].length) } : undefined;
}

export function questionNumber(line: string) {
  return questionStart(line)?.number;
}

export function removePdfPageLabels(source: SourceDocument, segments: Segment[]): Segment[] {
  const positions = new Map(
    source.ingestion?.segmentEvidence.flatMap(({ segmentId, provenance }) => {
      if (provenance.kind !== "pdf" || !provenance.bounds) return [];
      const { y0, y1 } = provenance.bounds;
      const margin = y1 <= 0.15 ? "top" : y0 >= 0.85 ? "bottom" : undefined;
      return margin
        ? [[segmentId.toLowerCase(), { margin, page: provenance.pageNumber }] as const]
        : [];
    }),
  );
  const occurrences = new Map<string, Set<number>>();
  const numberedFooters = new Set<number>();
  const inspected = segments.map((segment) => {
    const lines = segmentLines(segment.text).filter(
      (line) => !pageLabel.test(line) && !endMarker.test(line),
    );
    const position = positions.get(segment.id.toLowerCase());
    const first = lines[0];
    const footerPage =
      position?.margin === "bottom" && lines.length === 1 && first === String(position.page)
        ? position.page
        : undefined;
    if (footerPage !== undefined) numberedFooters.add(footerPage);
    const key =
      position &&
      lines.length === 1 &&
      first &&
      first.length <= 90 &&
      !questionStart(first) &&
      !letteredPart.test(first) &&
      !standaloneMarks.test(first)
        ? `${position.margin}:${first.normalize("NFKC").toLowerCase()}`
        : undefined;
    if (position && key) {
      const pages = occurrences.get(key) ?? new Set<number>();
      pages.add(position.page);
      occurrences.set(key, pages);
    }
    return { segment, lines, key, footerPage };
  });
  return inspected.flatMap(({ segment, lines, key, footerPage }) =>
    lines.length === 0 ||
    (key && (occurrences.get(key)?.size ?? 0) > 1) ||
    (footerPage !== undefined && numberedFooters.size > 1)
      ? []
      : [{ ...segment, text: lines.join("\n") }],
  );
}

export function hasLetteredQuestions(excerpts: readonly PdfExcerpt[]) {
  const lines = excerpts.flatMap(({ segments }) =>
    segments.flatMap(({ text }) => segmentLines(text)),
  );
  return lines.some((line, index) => {
    const start = questionStart(line);
    if (!start) return false;
    const letter = letteredPart.exec(start.body || lines[index + 1] || "")?.[1];
    return letter !== undefined && !romanPart.test(letter);
  });
}

type QuestionDraft = PdfExcerpt & { question: { title: string; summary: string } };

export function draftPdfQuestions(excerpts: readonly PdfExcerpt[]): QuestionDraft[] {
  const groups: {
    number?: string;
    title: string;
    parts: string[][];
    segments: Map<string, Segment>;
  }[] = [];
  let current: (typeof groups)[number] | undefined;
  let currentLetter: string | undefined;
  let previousPage: number | undefined;

  function beginQuestion(title: string, number?: string) {
    const group = { title, number, parts: [] as string[][], segments: new Map<string, Segment>() };
    groups.push(group);
    currentLetter = undefined;
    return group;
  }

  for (const { pageNumber, segments } of excerpts) {
    if (previousPage === undefined || pageNumber !== previousPage + 1) current = undefined;
    previousPage = pageNumber;
    for (const segment of segments) {
      for (const line of segmentLines(segment.text)) {
        if (instructionsHeading.test(line) || sectionHeading.test(line)) {
          current = undefined;
          continue;
        }
        if (isAdministrativeLine(line)) continue;
        const start = questionStart(line);
        const text = start?.body ?? line;
        const letter = letteredPart.exec(text)?.[1]?.toLowerCase();
        if (start && current?.number !== start.number) {
          current = beginQuestion(`Question ${start.number}`, start.number);
        } else if (!current && letter && !romanPart.test(letter)) {
          current = beginQuestion(
            pageNumber === undefined
              ? "Question continued"
              : `Question continued (page ${pageNumber})`,
          );
        }
        if (!current) continue;
        current.segments.set(segment.id, segment);
        if (!text) continue;
        const nextLetter = currentLetter && String.fromCharCode(currentLetter.charCodeAt(0) + 1);
        if (letter && (!romanPart.test(letter) || letter === nextLetter)) {
          current.parts.push([text]);
          currentLetter = letter;
        } else {
          const part = current.parts.at(-1);
          if (part) part.push(text);
          else current.parts.push([text]);
        }
      }
    }
  }

  return groups.flatMap(({ title, parts, segments }) => {
    const summary = parts.map((lines) => lines.join(" ")).join("\n");
    return summary ? [{ question: { title, summary }, segments: [...segments.values()] }] : [];
  });
}
