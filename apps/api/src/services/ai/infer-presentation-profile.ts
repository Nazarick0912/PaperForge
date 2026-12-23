import {
  AssessmentPresentationProfileSchema,
  type AssessmentPresentationProfile,
  type SourceTable,
} from "@paperforge/shared";
import type { z } from "zod";
import { MAX_STRUCTURAL_TEXT } from "./structural-evidence.js";
import { confirmedFractions } from "./fraction-marks.js";

type Header = NonNullable<AssessmentPresentationProfile["headerMeta"]>;

const question = /^(?:(?:question|soalan|q)\s*\.?\s*\d+\b|\d+[.)](?!\d))/i;
const section = /^(?:section|part|bahagian)\s+[\da-z]+\b/i;
const pageNumber =
  /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|satu|dua|tiga|empat|lima|enam|tujuh|lapan|sembilan|sepuluh|sebelas|belas|puluh|ratus|seratus)\b/i;
const pageSubject =
  /\b(?:paper|booklet|examination|test|kertas|buku soalan)\b(?: [\w-]+){0,4} (?:consists of|contains|comprises|has|mengandungi|terdiri(?: daripada)?|mempunyai|ada)\b/i;
const instructionLabel = /^(instructions?|arahan)\s*[:-]\s*/i;
const code = /\b(?!(?:TEST|QUIZ|EXAM|UJIAN|PAGE|SESI|YEAR)\b)[A-Z]{2,6}[- ]?\d{3,5}[A-Z]?\b/;

function isPageNotice(sentence: string) {
  const value = unbracket(sentence.replace(instructionLabel, ""));
  const subject = pageSubject.exec(value);
  const count = subject ? value.slice(subject.index + subject[0].length).trim() : value;
  const number = pageNumber.exec(count);
  if (!number || (!subject && number.index !== 0)) return false;
  const after = count.slice(number.index + number[0].length);
  if (subject) return /^(?:[- ](?:\w+|\(\d+\))){0,4} (?:pages?|muka surat|halaman)\b/i.test(after);
  return /^(?:[- ](?:belas|puluh|one|two|three|four|five|six|seven|eight|nine|satu|dua|tiga|empat|lima|enam|tujuh|lapan|sembilan)){0,2}(?: \(\d+\))?(?: (?:printed|numbered|A4|bercetak)){0,2} (?:pages?|muka surat|halaman)\.?$/i.test(
    after,
  );
}

function readBody(segments: readonly (string | SourceTable)[], headerFooter: readonly string[]) {
  let remaining = MAX_STRUCTURAL_TEXT;
  function linesOf(text: string) {
    const prefix = text.slice(0, remaining);
    remaining -= prefix.length;
    const lines = prefix.split(/[\r\n\u2028\u2029]+/);
    if (prefix.length < text.length) lines.pop(); // Never infer from a truncated line.
    return lines
      .filter((line) => line.length <= 1000)
      .map((line) => line.trim().replace(/\s+/g, " "))
      .filter(Boolean);
  }
  const lines: string[] = [];
  const choices: string[] = [];
  const allocations: string[] = [];
  for (const segment of segments) {
    const table = typeof segment !== "string";
    if (!remaining) break;
    const block: string[] = [];
    if (table) {
      for (const { content } of [...segment.cells].sort(
        (a, b) => a.row - b.row || a.column - b.column,
      )) {
        if (!remaining) break;
        if (content.state === "text") block.push(...linesOf(content.text));
        else remaining--;
      }
    } else block.push(...linesOf(segment));
    // A grid within a question can contain A–D labels or bracketed data.
    // Count those ambiguous cues only in tables that also lay out questions.
    const questionLayout = !table || block.some((line) => question.test(line));
    for (const line of block) {
      lines.push(line);
      if (questionLayout) choices.push(line);
      if (questionLayout || !/^\[\s*\d+(?:\.\d+)?\s*\]$/.test(line)) allocations.push(line);
    }
  }
  const chrome: string[] = [];
  for (const text of headerFooter) {
    if (!remaining) break;
    chrome.push(...linesOf(text));
  }
  return { lines, choices, allocations, chrome };
}

function bilingual(lines: string[]) {
  const english =
    /\b(?:questions?|section|instructions?|duration|examination|marks?|answer all|academic session|printed pages?)\b/i;
  const malay = [
    /\bmasa\s*:/i,
    /\barahan\b/i,
    /\bjawab\b/i,
    /\bbahagian\b/i,
    /\bsoalan\b/i,
    /\bmuka surat\b/i,
    /\bmarkah\b/i,
    /\bsila pastikan\b/i,
    /\bkertas (?:soalan|peperiksaan|ini)\b/i,
  ];
  return (
    lines.some((line) => english.test(line)) &&
    malay.filter((cue) => lines.some((line) => cue.test(line))).length >= 2
  );
}

function markNotation(lines: string[]): AssessmentPresentationProfile["markNotation"] | undefined {
  let square = 0;
  let parentheses = 0;
  const fractionCount = Math.max(0, ...confirmedFractions(lines).values());
  for (const line of lines) {
    if (/(?:^| )\[ *\d+(?:\.\d+)? *(?:(?:marks?|markah) *)?\]$/i.test(line)) square++;
    if (/\( *\d+(?:\.\d+)? *(?:marks?|markah) *\)$/i.test(line)) parentheses++;
  }
  if (fractionCount > square + parentheses) return "fraction-total";
  if (parentheses > square + fractionCount) return "parentheses-marks";
  if (square > parentheses + fractionCount) return "square-brackets";
}

function unbracket(text: string) {
  return text.replace(/^\[(.*)\]$|^\((.*)\)$/, "$1$2").trim();
}

function isKeyLine(line: string) {
  const text = unbracket(line.replace(instructionLabel, ""));
  if (/^(?:answers?|jawapan) *:/i.test(text)) return true;
  const pairs = text.match(/\bq?\d+ *[-.):=] *\(?[a-z]\b/gi);
  if ((pairs?.length ?? 0) >= 2) return true;
  const options = text.replace(/^(?:answers?|jawapan) /i, "");
  return /^(?:\(?[a-e]\)?(?:[,;/] ?| (?:and )?))*\(?[a-e]\)?\.?$/i.test(options);
}

function addInstruction(header: Header, sentence: string) {
  const instruction = sentence.match(instructionLabel);
  const value = unbracket(sentence.replace(instructionLabel, ""));
  if (!value || value.length > 500 || isKeyLine(sentence)) return;
  const malay =
    /^arahan$/i.test(instruction?.[1] ?? "") || /^(?:jawab|sila|semua soalan)\b/i.test(value);
  if (!instruction) {
    if (/^(?:answer|choose|attempt|jawab)\b/i.test(value)) {
      if (/^answer (?:to|for) (?:the )?question\b/i.test(value)) return;
      if (
        !/\b(?:questions?|sections?|parts?|items?|soalan|bahagian|spaces?|booklets?|sheets?|sentences?|words?|ink|pen|pencil|ruang|ayat|buku|kertas)\b/i.test(
          value,
        )
      )
        return;
    } else if (!/^(?:all questions|do not|write your|sila|semua soalan)\b/i.test(value)) return;
  }
  const list = (header[malay ? "secondaryInstructions" : "instructions"] ??= []);
  if (list.length < 20) list.push(value);
}

function readHeader(cover: string[], chrome: string[]) {
  const header: Header = {};
  let count = false;
  function set(
    key: Exclude<keyof Header, "instructions" | "secondaryInstructions">,
    value?: string,
  ) {
    if (!value) return;
    const text = unbracket(value.trim());
    if (text && text.length <= 200 && !/\p{Cc}/u.test(text) && !isPageNotice(text))
      header[key] ??= text;
  }
  for (const line of chrome) set("runningCode", line.match(code)?.[0]);

  for (const [index, raw] of [...cover, ...chrome].entries()) {
    const inChrome = index >= cover.length;
    // A translation may be bracketed on the same line as its English counterpart.
    const parts = raw.split(
      /(?<![:-])(?:\s*\/\s*|\s+)(?=[[(]?(?:masa|duration|arahan|instructions?)\s*[:-]|[[(](?:jawab|answer)\b|jawab\b)/i,
    );
    for (const part of parts) {
      const line = unbracket(part);
      const duration = line.match(/^(duration|time(?: allowed)?|masa)\s*[:-]\s*(.+)$/i);
      if (duration) {
        set(/^masa$/i.test(duration[1]!) ? "secondaryDurationLabel" : "durationLabel", duration[2]);
        continue;
      }
      const institution = line.match(/^(?:institution|university|institusi)\s*:\s*(.+)$/i);
      if (institution) set("institution", institution[1]);
      else if (
        /^(?:university|universiti|college|institute|institut) .+|^[\p{L} .'-]+ (?:university|college|institute)$/iu.test(
          line,
        )
      )
        set("institution", line);
      const faculty = line.match(/^(?:faculty|school|faculty or school|fakulti)\s*:\s*(.+)$/i);
      if (faculty) set("facultyOrSchool", faculty[1]);
      else if (/^(?:(?:faculty|school) of |fakulti |pusat pengajian )/i.test(line))
        set("facultyOrSchool", line);
      if (
        /^(?:(?:academic session|session|sesi akademik|academic year)\b|\d{4}.*(?:academic session|sesi akademik|academic year)$)/i.test(
          line,
        ) &&
        /\d{4}/.test(line)
      )
        set(
          "academicSession",
          line.replace(/^(?:academic session|session|sesi akademik|academic year)\s*:\s*/i, ""),
        );
      const course = line.replace(/^(?:course(?: code)?|kod kursus)\s*:\s*/i, "");
      const courseCode = course.match(code)?.[0];
      if (courseCode && course.startsWith(courseCode) && !inChrome) {
        set("courseCode", courseCode);
        set("courseTitle", course.slice(courseCode.length).replace(/^[\s:–—-]+/, ""));
        // A masthead table can put the code, separator and title in separate cells.
        if (course === courseCode && /^[-–—]$/.test(cover[index + 1] ?? "")) {
          set("courseTitle", cover[index + 2]);
        }
      }
      set("courseTitle", line.match(/^(?:course (?:title|name)|nama kursus)\s*:\s*(.+)$/i)?.[1]);

      // Check whole lists first: "2. C" also looks like a sentence boundary.
      if (inChrome || isKeyLine(line)) continue;
      for (const sentence of line.split(/(?<=[.!?])\s+/)) {
        if (isPageNotice(sentence)) count = true;
        else addInstruction(header, sentence);
      }
    }
  }
  return { header, count };
}

function hasChoiceRuns(lines: string[], explicitChoice: boolean) {
  // Individually graded a–d subquestions can otherwise look like four alternatives.
  let options = "";
  let runs = 0;
  let questions = 0;
  for (const line of lines) {
    if (question.test(line)) {
      options = "";
      questions++;
    }
    const option = line.match(/^\(?([a-d])[.)]\s+/i);
    if (!option) continue;
    if (/(?:\(\d+ *\/|\b\d+ *(?:marks?|markah)[)\]]|\[\d+\]$)/i.test(line)) return false;
    options += option[1]!.toUpperCase();
    if (options === "ABCD") runs++;
  }
  return runs > 0 && (explicitChoice || runs === questions);
}

function paperStyle(lines: string[], choices: string[], cover: string[], hasCover: boolean) {
  const headings = lines.filter(
    (line) =>
      section.test(line) ||
      /^(?:structured|subjective|objective|multiple[- ]choice|mcq)\b/i.test(line),
  );
  const structured = headings.some((line) =>
    /\b(?:structured|subjective|struktur|subjektif)\b/i.test(line),
  );
  const objective = headings.some((line) =>
    /\b(?:objective|multiple[- ]choice|mcqs?|objektif|aneka pilihan)\b/i.test(line),
  );
  if (structured && objective) return "mixed-test";
  const explicitChoice =
    objective || cover.some((line) => /\b(?:mcqs?|multiple[- ]choice)\b/i.test(line));
  if (!structured && hasChoiceRuns(choices, explicitChoice)) return "objective-test";
  if (
    hasCover ||
    (cover.some((line) => /\b(?:examination|peperiksaan)\b/i.test(line)) &&
      !cover.some((line) => /\b(?:test|quiz|ujian)\b/i.test(line)))
  )
    return "formal-examination";
}

/** Local-only projection of selected native text, tables and header/footer paragraphs. */
export function inferPresentationProfile(
  segments: readonly (string | SourceTable)[],
  headerFooter: readonly string[] = [],
): AssessmentPresentationProfile | undefined {
  const { lines, choices, allocations, chrome } = readBody(segments, headerFooter);
  const all = [...lines, ...chrome];
  const start = lines.findIndex(
    (line) => question.test(line) || section.test(line) || /^\(a\)/i.test(line),
  );
  const cover = lines.slice(0, start < 0 ? lines.length : start);
  const { header, count } = readHeader(cover, chrome);
  const hasCover =
    count ||
    [
      header.institution,
      header.academicSession,
      header.courseCode || header.courseTitle,
      header.durationLabel || header.secondaryDurationLabel,
      header.instructions || header.secondaryInstructions,
    ].filter(Boolean).length >= 3;

  const profile: z.input<typeof AssessmentPresentationProfileSchema> = {};
  const label = [...cover, ...chrome]
    .map(
      (line) =>
        line.match(
          /^[\p{P}\s]*(sulit\s*\/\s*confidential|sulit|(?:strictly )?confidential)[\p{P}\s]*$/iu,
        )?.[1],
    )
    .find(Boolean);
  if (label) profile.confidentialityLabel = label;
  if (bilingual(all)) profile.languageMode = "bilingual-en-ms";
  const notation = markNotation(allocations);
  if (notation) profile.markNotation = notation;
  if (
    lines.some(
      (line, i) =>
        /^1\.(?!\d)/.test(line) && (/\(a\)/i.test(line) || /^\(a\)/i.test(lines[i + 1] ?? "")),
    )
  )
    profile.numberingStyle = "academic-nested";
  const dashed = all.some((line) => /^[-–—]\s*\d+\s*[-–—]$/.test(line));
  const continuation = all.some((line) => /^(?:…|\. ?\. ?\.)\s*\d+\s*\/\s*[-–—]$/.test(line));
  if (dashed || continuation || count)
    profile.runningChrome = {
      ...(dashed && { pageNumberStyle: "dashed" }),
      ...(continuation && { showContinuationMarker: true }),
      ...(count && { showCoverPageCount: true }),
    };
  if (hasCover) profile.includeCoverPage = true;
  const style = paperStyle(lines, choices, cover, hasCover);
  if (style) profile.paperStyle = style;
  const body = start < 0 ? lines : lines.slice(start);
  if (body.filter((line) => /^(?:[_.]\s*){6,}$/.test(line)).length >= 2)
    profile.writeInSpace = "ruled";
  else if (
    lines.some((line) =>
      /\b(?:answer|write|respond)\b.{0,48}\bin (?:the )?spaces? provided\b/i.test(line),
    )
  )
    profile.writeInSpace = "compact";
  if (Object.keys(header).length) profile.headerMeta = header;
  return Object.keys(profile).length
    ? AssessmentPresentationProfileSchema.parse(profile)
    : undefined;
}
